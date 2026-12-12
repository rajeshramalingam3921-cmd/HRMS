import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  assignCourseSchema, certificationReviewSchema, certificationSchema, courseSchema, courseUpdateSchema, enrollmentActionSchema,
  mySkillsSchema, skillSchema, skillUpdateSchema,
  type Certification, type Course, type Enrollment, type MySkill, type Skill, type SkillMatrix,
} from '@peopleos/shared';
import { requirePermission } from '../auth/plugin.js';
import { employeeScopeFilter, findEmployeeInScope } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notifyEmployee, notifyRoles } from '../lib/notify.js';
import { parse } from '../lib/validate.js';

type Auth = ReturnType<typeof requirePermission>;
const idParam = z.object({ id: z.uuid() });
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
const NO_ID = '00000000-0000-0000-0000-000000000000';
const LIVE = ['ASSIGNED', 'IN_PROGRESS'] as const;
const LEARNING_PERMS = ['learning.self', 'learning.read', 'learning.manage'] as const;
const name = (f: string | null, l: string | null) => `${f ?? ''} ${l ?? ''}`.trim();

function requireLearning(req: Parameters<typeof requirePermission>[0]): Auth {
  const auth = requirePermission(req);
  if (!LEARNING_PERMS.some((p) => auth.permissions.has(p))) throw forbidden();
  return auth;
}

/**
 * Learning records. Completion is self-reported by the employee (or recorded by a
 * manager/HR) and can be confirmed by someone else — never by the person who recorded it.
 * Certifications are verified by HR, never by their owner. "Verified" means a person
 * checked the certificate; PeopleOS does not contact issuers.
 */
export async function learningRoutes(app: FastifyInstance) {
  const { db } = app;

  async function inCompany(auth: Auth, employeeId: string) {
    return db.selectFrom('employees').select(['id', 'status']).where('id', '=', employeeId).where('company_id', '=', auth.companyId).executeTakeFirst();
  }
  /** May the caller act on someone else's learning (assign, record, confirm, cancel)? */
  async function canAssignFor(auth: Auth, employeeId: string) {
    if (employeeId === auth.employeeId) return false;
    if (auth.permissions.has('learning.manage')) return !!(await inCompany(auth, employeeId));
    if (!auth.permissions.has('learning.assign')) return false;
    return !!(await findEmployeeInScope(db, auth, employeeId));
  }
  async function canViewFor(auth: Auth, employeeId: string) {
    if (employeeId === auth.employeeId) return auth.permissions.has('learning.self');
    if (auth.permissions.has('learning.manage')) return !!(await inCompany(auth, employeeId));
    if (!auth.permissions.has('learning.read')) return false;
    return !!(await findEmployeeInScope(db, auth, employeeId));
  }

  // ---------------------------------------------------------------- Courses
  app.get('/api/learning/courses', async (req): Promise<Course[]> => {
    const auth = requireLearning(req);
    const manage = auth.permissions.has('learning.manage');
    let q = db.selectFrom('courses as c').selectAll('c')
      .select([
        sql<number>`(SELECT count(*) FROM course_enrollments x WHERE x.course_id = c.id AND x.status IN ('ASSIGNED','IN_PROGRESS'))::int`.as('active'),
        sql<number>`(SELECT count(*) FROM course_enrollments x WHERE x.course_id = c.id AND x.status = 'COMPLETED')::int`.as('done'),
      ])
      .where('c.company_id', '=', auth.companyId);
    if (!manage) q = q.where('c.status', '=', 'ACTIVE');
    const rows = await q.orderBy('c.is_mandatory', 'desc').orderBy('c.title').execute();
    const mine = auth.employeeId ? await db.selectFrom('course_enrollments').select(['id', 'course_id', 'status', 'due_date', 'completed_at', 'created_at'])
      .where('employee_id', '=', auth.employeeId).where('status', '<>', 'CANCELLED').orderBy('created_at', 'desc').execute() : [];
    return rows.map((c) => {
      const e = mine.filter((m) => m.course_id === c.id).sort((a, b) => Number(!LIVE.includes(a.status as never)) - Number(!LIVE.includes(b.status as never)))[0];
      return {
        id: c.id, title: c.title, description: c.description, category: c.category, delivery: c.delivery, provider: c.provider, url: c.url,
        durationHours: c.duration_hours === null ? null : Number(c.duration_hours), isMandatory: c.is_mandatory, validityMonths: c.validity_months,
        autoRecertify: c.auto_recertify, recertLeadDays: c.recert_lead_days,
        status: c.status, activeEnrollments: manage ? c.active : 0, completions: manage ? c.done : 0,
        myEnrollment: e ? { id: e.id, status: e.status, dueDate: e.due_date, completedAt: iso(e.completed_at) } : null,
      };
    });
  });

  app.post('/api/learning/courses', async (req, reply) => {
    const auth = requirePermission(req, 'learning.manage');
    const b = parse(courseSchema, req.body);
    if (b.autoRecertify && !b.validityMonths) throw badRequest('Set how long a completion stays valid to recertify automatically.', { validityMonths: 'Required for recertification' });
    const row = await db.insertInto('courses').values({
      company_id: auth.companyId, title: b.title, description: b.description ?? null, category: b.category, delivery: b.delivery,
      provider: b.provider ?? null, url: b.url ?? null, duration_hours: b.durationHours ?? null, is_mandatory: b.isMandatory,
      validity_months: b.validityMonths ?? null, auto_recertify: b.autoRecertify, recert_lead_days: b.recertLeadDays, created_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'course.created', entityType: 'course', entityId: row.id });
    return reply.code(201).send({ id: row.id });
  });

  app.patch('/api/learning/courses/:id', async (req) => {
    const auth = requirePermission(req, 'learning.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(courseUpdateSchema, req.body);
    const c = await db.selectFrom('courses').select(['id', 'validity_months', 'auto_recertify']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!c) throw notFound();
    const validity = b.validityMonths !== undefined ? b.validityMonths : c.validity_months;
    if ((b.autoRecertify ?? c.auto_recertify) && !validity) {
      throw badRequest('Set how long a completion stays valid to recertify automatically.', { validityMonths: 'Required for recertification' });
    }
    await db.updateTable('courses').set({
      title: b.title, description: b.description, category: b.category, delivery: b.delivery, provider: b.provider, url: b.url,
      duration_hours: b.durationHours, is_mandatory: b.isMandatory, validity_months: b.validityMonths, status: b.status,
      auto_recertify: b.autoRecertify, recert_lead_days: b.recertLeadDays,
    }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: b.status === 'ARCHIVED' ? 'course.archived' : 'course.updated', entityType: 'course', entityId: id, changedFields: Object.keys(b) });
    return { ok: true };
  });

  async function activeCourse(auth: Auth, id: string) {
    const c = await db.selectFrom('courses').select(['id', 'title', 'status']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!c) throw notFound();
    if (c.status !== 'ACTIVE') throw conflict('This course is archived.');
    return c;
  }

  app.post('/api/learning/courses/:id/enroll', async (req, reply) => {
    const auth = requirePermission(req, 'learning.self');
    const { id } = parse(idParam, req.params);
    if (!auth.employeeId) throw badRequest('Your user is not linked to an employee record.');
    await activeCourse(auth, id);
    const row = await db.insertInto('course_enrollments').values({
      company_id: auth.companyId, course_id: id, employee_id: auth.employeeId, source: 'SELF',
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'enrollment.self_enrolled', entityType: 'course_enrollment', entityId: row.id, metadata: { courseId: id } });
    return reply.code(201).send({ id: row.id });
  });

  app.post('/api/learning/courses/:id/assign', async (req) => {
    const auth = requirePermission(req);
    if (!auth.permissions.has('learning.assign') && !auth.permissions.has('learning.manage')) throw forbidden();
    const { id } = parse(idParam, req.params);
    const b = parse(assignCourseSchema, req.body);
    const course = await activeCourse(auth, id);
    const ids = [...new Set(b.employeeIds)];
    for (const e of ids) {
      if (!(await canAssignFor(auth, e))) throw badRequest('Please correct the highlighted fields.', { employeeIds: e === auth.employeeId ? 'Use "Enroll" to add a course for yourself' : 'One or more employees are outside your scope' });
    }
    const exited = await db.selectFrom('employees').select('id').where('id', 'in', ids).where('status', '=', 'EXITED').execute();
    if (exited.length) throw badRequest('Please correct the highlighted fields.', { employeeIds: 'Exited employees cannot be assigned courses' });
    const result = await db.transaction().execute(async (trx) => {
      const live = await trx.selectFrom('course_enrollments').select('employee_id').where('course_id', '=', id).where('employee_id', 'in', ids)
        .where('status', 'in', [...LIVE]).execute();
      const skip = new Set(live.map((l) => l.employee_id));
      const todo = ids.filter((e) => !skip.has(e));
      if (todo.length) {
        await trx.insertInto('course_enrollments').values(todo.map((e) => ({
          company_id: auth.companyId, course_id: id, employee_id: e, source: 'ASSIGNED' as const, assigned_by: auth.user.id, due_date: b.dueDate ?? null,
        }))).execute();
      }
      return { assigned: todo, skipped: ids.length - todo.length };
    });
    for (const e of result.assigned) {
      await notifyEmployee(db, auth.companyId, e, { type: 'learning', title: `Course assigned: ${course.title}`, body: b.dueDate ? `Due ${b.dueDate}` : undefined, link: '/learning' });
    }
    await writeAudit(db, req, { action: 'course.assigned', entityType: 'course', entityId: id, metadata: { assigned: result.assigned.length, skipped: result.skipped, dueDate: b.dueDate ?? null } });
    return { assigned: result.assigned.length, skipped: result.skipped };
  });

  // ---------------------------------------------------------------- Enrollments
  app.get('/api/learning/enrollments', async (req): Promise<Enrollment[]> => {
    const auth = requireLearning(req);
    const q = parse(z.object({
      view: z.enum(['mine', 'team']).default('mine'),
      status: z.enum(['live', 'completed', 'overdue', 'all']).default('all'),
      courseId: z.uuid().optional(),
      employeeId: z.uuid().optional(),
    }), req.query);
    let base = db.selectFrom('course_enrollments as x').innerJoin('courses as c', 'c.id', 'x.course_id').innerJoin('employees as e', 'e.id', 'x.employee_id')
      .leftJoin('users as ua', 'ua.id', 'x.assigned_by').leftJoin('users as uc', 'uc.id', 'x.confirmed_by')
      .select(['x.id', 'x.course_id', 'x.employee_id', 'x.source', 'x.auto_reason', 'x.due_date', 'x.status', 'x.started_at', 'x.completed_at', 'x.completion_note',
        'x.completed_by', 'x.confirmed_at', 'c.title', 'c.category', 'c.is_mandatory', 'c.url', 'c.validity_months', 'e.first_name', 'e.last_name',
        'e.employee_code', 'ua.full_name as assigned_by_name', 'uc.full_name as confirmed_by_name',
        sql<boolean>`x.status IN ('ASSIGNED','IN_PROGRESS') AND x.due_date < current_date`.as('overdue'),
        sql<string | null>`CASE WHEN x.completed_at IS NOT NULL AND c.validity_months IS NOT NULL THEN to_char((x.completed_at + make_interval(months => c.validity_months))::date, 'YYYY-MM-DD') END`.as('valid_until')])
      .where('x.company_id', '=', auth.companyId);
    let team = false;
    if (q.view === 'team') {
      if (!auth.permissions.has('learning.read') && !auth.permissions.has('learning.manage')) throw forbidden();
      team = true;
      base = base.where(employeeScopeFilter(auth)).where('e.id', '<>', auth.employeeId ?? NO_ID);
      if (q.employeeId) base = base.where('x.employee_id', '=', q.employeeId);
    } else {
      if (!auth.employeeId || !auth.permissions.has('learning.self')) return [];
      base = base.where('x.employee_id', '=', auth.employeeId);
    }
    if (q.courseId) base = base.where('x.course_id', '=', q.courseId);
    if (q.status === 'live') base = base.where('x.status', 'in', [...LIVE]);
    if (q.status === 'completed') base = base.where('x.status', '=', 'COMPLETED');
    if (q.status === 'overdue') base = base.where('x.status', 'in', [...LIVE]).where('x.due_date', '<', sql<string>`current_date`);
    const rows = await base.orderBy(sql`CASE x.status WHEN 'IN_PROGRESS' THEN 0 WHEN 'ASSIGNED' THEN 1 WHEN 'COMPLETED' THEN 2 ELSE 3 END`)
      .orderBy(sql`x.due_date NULLS LAST`).orderBy('x.created_at', 'desc').limit(1000).execute();
    // Team rows are already limited to the caller's data scope, so "assign" rights apply to all of them.
    const assigner = team && (auth.permissions.has('learning.manage') || auth.permissions.has('learning.assign'));
    return rows.map((r) => {
      const live = r.status === 'ASSIGNED' || r.status === 'IN_PROGRESS';
      const own = r.employee_id === auth.employeeId;
      return {
        id: r.id, courseId: r.course_id, courseTitle: r.title, category: r.category, isMandatory: r.is_mandatory, url: r.url,
        employeeId: r.employee_id, employeeName: name(r.first_name, r.last_name), employeeCode: r.employee_code, source: r.source, autoReason: r.auto_reason,
        assignedByName: r.assigned_by_name, dueDate: r.due_date, status: r.status, startedAt: iso(r.started_at), completedAt: iso(r.completed_at),
        completionNote: r.completion_note, confirmedByName: r.confirmed_by_name, confirmedAt: iso(r.confirmed_at), validUntil: r.valid_until,
        overdue: !!r.overdue,
        canProgress: live && (own ? auth.permissions.has('learning.self') : assigner),
        canConfirm: r.status === 'COMPLETED' && !r.confirmed_at && assigner && !own && r.completed_by !== auth.user.id,
        canCancel: live && (assigner || (own && r.source === 'SELF')),
      };
    });
  });

  app.patch('/api/learning/enrollments/:id', async (req) => {
    const auth = requireLearning(req);
    const { id } = parse(idParam, req.params);
    const b = parse(enrollmentActionSchema, req.body);
    const x = await db.selectFrom('course_enrollments as x').innerJoin('courses as c', 'c.id', 'x.course_id')
      .select(['x.employee_id', 'x.status', 'x.source', 'x.completed_by', 'x.confirmed_at', 'c.title'])
      .where('x.id', '=', id).where('x.company_id', '=', auth.companyId).executeTakeFirst();
    if (!x || !(await canViewFor(auth, x.employee_id))) throw notFound();
    const own = x.employee_id === auth.employeeId;
    const assigner = !own && (await canAssignFor(auth, x.employee_id));
    const live = x.status === 'ASSIGNED' || x.status === 'IN_PROGRESS';

    switch (b.action) {
      case 'start':
        if (!(own ? auth.permissions.has('learning.self') : assigner)) throw forbidden();
        if (x.status !== 'ASSIGNED') throw conflict('Only a course that has not started can be started.');
        await db.updateTable('course_enrollments').set({ status: 'IN_PROGRESS', started_at: new Date() }).where('id', '=', id).execute();
        break;
      case 'complete':
        if (!(own ? auth.permissions.has('learning.self') : assigner)) throw forbidden();
        if (!live) throw conflict('This enrollment is already finished.');
        await db.updateTable('course_enrollments').set({
          status: 'COMPLETED', completed_at: new Date(), completed_by: auth.user.id, completion_note: b.note ?? null,
        }).where('id', '=', id).execute();
        if (!own) await notifyEmployee(db, auth.companyId, x.employee_id, { type: 'learning', title: `Completion recorded: ${x.title}`, link: '/learning' });
        break;
      case 'confirm':
        if (!assigner) throw forbidden();
        if (x.status !== 'COMPLETED' || x.confirmed_at) throw conflict('Only an unconfirmed completion can be confirmed.');
        if (x.completed_by === auth.user.id) throw forbidden('Someone other than the person who recorded the completion must confirm it.');
        await db.updateTable('course_enrollments').set({ confirmed_by: auth.user.id, confirmed_at: new Date() }).where('id', '=', id).execute();
        await notifyEmployee(db, auth.companyId, x.employee_id, { type: 'learning', title: `Completion confirmed: ${x.title}`, link: '/learning' });
        break;
      case 'cancel':
        if (!(assigner || (own && x.source === 'SELF'))) throw forbidden();
        if (!live) throw conflict('This enrollment is already finished.');
        await db.updateTable('course_enrollments').set({ status: 'CANCELLED', cancelled_by: auth.user.id, cancel_note: b.note ?? null }).where('id', '=', id).execute();
        if (!own) await notifyEmployee(db, auth.companyId, x.employee_id, { type: 'learning', title: `Course assignment withdrawn: ${x.title}`, link: '/learning' });
        break;
    }
    await writeAudit(db, req, { action: `enrollment.${b.action}`, entityType: 'course_enrollment', entityId: id, metadata: { employeeId: x.employee_id } });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Certifications
  const certQuery = (companyId: string) => db.selectFrom('certifications as k').innerJoin('employees as e', 'e.id', 'k.employee_id')
    .leftJoin('users as v', 'v.id', 'k.verified_by').leftJoin('stored_files as f', 'f.id', 'k.file_id')
    .selectAll('k').select(['e.first_name', 'e.last_name', 'v.full_name as verified_by_name', 'f.original_name as file_name', 'f.size_bytes as file_size', 'f.scan_status as file_scan',
      sql<string>`CASE WHEN k.expires_on IS NULL THEN 'NONE' WHEN k.expires_on < current_date THEN 'EXPIRED' WHEN k.expires_on <= current_date + 60 THEN 'EXPIRING' ELSE 'VALID' END`.as('expiry')])
    .where('k.company_id', '=', companyId);

  app.get('/api/learning/certifications', async (req): Promise<Certification[]> => {
    const auth = requireLearning(req);
    const q = parse(z.object({ view: z.enum(['mine', 'team', 'review']).default('mine') }), req.query);
    let base = certQuery(auth.companyId);
    if (q.view === 'review') {
      if (!auth.permissions.has('learning.manage')) throw forbidden();
      base = base.where('k.status', '=', 'PENDING').where('k.employee_id', '<>', auth.employeeId ?? NO_ID);
    } else if (q.view === 'team') {
      if (!auth.permissions.has('learning.read') && !auth.permissions.has('learning.manage')) throw forbidden();
      base = base.where(employeeScopeFilter(auth)).where('e.id', '<>', auth.employeeId ?? NO_ID);
    } else {
      if (!auth.employeeId || !auth.permissions.has('learning.self')) return [];
      base = base.where('k.employee_id', '=', auth.employeeId);
    }
    const rows = await base.orderBy(sql`CASE k.status WHEN 'PENDING' THEN 0 WHEN 'REJECTED' THEN 1 ELSE 2 END`).orderBy(sql`k.expires_on NULLS LAST`).limit(1000).execute();
    const manage = auth.permissions.has('learning.manage');
    return rows.map((k) => {
      const own = k.employee_id === auth.employeeId;
      return {
        id: k.id, employeeId: k.employee_id, employeeName: name(k.first_name, k.last_name), name: k.name, issuer: k.issuer,
        credentialId: k.credential_id, issuedOn: k.issued_on, expiresOn: k.expires_on, status: k.status, reviewNote: k.review_note,
        verifiedByName: k.verified_by_name, verifiedAt: iso(k.verified_at), expiry: k.expiry as Certification['expiry'],
        canEdit: own ? auth.permissions.has('learning.self') : manage, canReview: manage && !own && k.status === 'PENDING',
        attachment: k.file_name ? { name: k.file_name, size: k.file_size ?? 0, scanStatus: k.file_scan ?? 'NOT_SCANNED' } : null,
      };
    });
  });

  app.post('/api/learning/certifications', async (req, reply) => {
    const auth = requireLearning(req);
    const b = parse(certificationSchema, req.body);
    const employeeId = b.employeeId ?? auth.employeeId;
    if (!employeeId) throw badRequest('Your user is not linked to an employee record.');
    if (employeeId === auth.employeeId) {
      if (!auth.permissions.has('learning.self')) throw forbidden();
    } else if (!auth.permissions.has('learning.manage') || !(await inCompany(auth, employeeId))) throw forbidden();
    const row = await db.insertInto('certifications').values({
      company_id: auth.companyId, employee_id: employeeId, name: b.name, issuer: b.issuer, credential_id: b.credentialId ?? null,
      issued_on: b.issuedOn, expires_on: b.expiresOn ?? null, created_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await notifyRoles(db, auth.companyId, ['HR_ADMIN', 'HR_EXECUTIVE'], { type: 'learning', title: `Certification to verify: ${b.name}`, link: '/learning?tab=verify' });
    await writeAudit(db, req, { action: 'certification.added', entityType: 'certification', entityId: row.id, metadata: { employeeId } });
    return reply.code(201).send({ id: row.id });
  });

  /** Editing a certification sends it back for verification. */
  app.put('/api/learning/certifications/:id', async (req) => {
    const auth = requireLearning(req);
    const { id } = parse(idParam, req.params);
    const b = parse(certificationSchema, req.body);
    const k = await db.selectFrom('certifications').select(['employee_id']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!k) throw notFound();
    const own = k.employee_id === auth.employeeId;
    if (!(own ? auth.permissions.has('learning.self') : auth.permissions.has('learning.manage'))) {
      if (await canViewFor(auth, k.employee_id)) throw forbidden();
      throw notFound();
    }
    await db.updateTable('certifications').set({
      name: b.name, issuer: b.issuer, credential_id: b.credentialId ?? null, issued_on: b.issuedOn, expires_on: b.expiresOn ?? null,
      status: 'PENDING', verified_by: null, verified_at: null, review_note: null,
    }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'certification.updated', entityType: 'certification', entityId: id, metadata: { employeeId: k.employee_id } });
    return { ok: true };
  });

  app.post('/api/learning/certifications/:id/review', async (req) => {
    const auth = requirePermission(req, 'learning.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(certificationReviewSchema, req.body);
    const k = await db.selectFrom('certifications').select(['employee_id', 'status', 'name']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!k) throw notFound();
    if (k.employee_id === auth.employeeId) throw forbidden('You cannot verify your own certification.');
    if (k.status !== 'PENDING') throw conflict('This certification has already been reviewed.');
    await db.updateTable('certifications').set({ status: b.decision, review_note: b.note ?? null, verified_by: auth.user.id, verified_at: new Date() })
      .where('id', '=', id).execute();
    await notifyEmployee(db, auth.companyId, k.employee_id, {
      type: 'learning', title: b.decision === 'VERIFIED' ? `Certification verified: ${k.name}` : `Certification not verified: ${k.name}`, body: b.note ?? undefined, link: '/learning?tab=certifications',
    });
    await writeAudit(db, req, { action: b.decision === 'VERIFIED' ? 'certification.verified' : 'certification.rejected', entityType: 'certification', entityId: id, metadata: { employeeId: k.employee_id } });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Skills
  app.get('/api/learning/skills', async (req): Promise<Skill[]> => {
    const auth = requireLearning(req);
    let q = db.selectFrom('skills as s').select(['s.id', 's.name', 's.category', 's.is_active',
      sql<number>`(SELECT count(*) FROM employee_skills x WHERE x.skill_id = s.id)::int`.as('holders')]).where('s.company_id', '=', auth.companyId);
    if (!auth.permissions.has('learning.manage')) q = q.where('s.is_active', '=', true);
    const rows = await q.orderBy('s.category').orderBy('s.name').execute();
    return rows.map((s) => ({ id: s.id, name: s.name, category: s.category, isActive: s.is_active, holders: s.holders }));
  });

  app.post('/api/learning/skills', async (req, reply) => {
    const auth = requirePermission(req, 'learning.manage');
    const b = parse(skillSchema, req.body);
    const row = await db.insertInto('skills').values({ company_id: auth.companyId, name: b.name, category: b.category ?? null }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'skill.created', entityType: 'skill', entityId: row.id });
    return reply.code(201).send({ id: row.id });
  });

  app.patch('/api/learning/skills/:id', async (req) => {
    const auth = requirePermission(req, 'learning.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(skillUpdateSchema, req.body);
    const r = await db.updateTable('skills').set({ name: b.name, category: b.category, is_active: b.isActive })
      .where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!Number(r.numUpdatedRows)) throw notFound();
    await writeAudit(db, req, { action: 'skill.updated', entityType: 'skill', entityId: id, changedFields: Object.keys(b) });
    return { ok: true };
  });

  app.get('/api/learning/my-skills', async (req): Promise<MySkill[]> => {
    const auth = requirePermission(req, 'learning.self');
    if (!auth.employeeId) return [];
    const rows = await db.selectFrom('employee_skills as x').innerJoin('skills as s', 's.id', 'x.skill_id')
      .select(['x.skill_id', 's.name', 's.category', 'x.level', 'x.updated_at']).where('x.employee_id', '=', auth.employeeId).orderBy('s.name').execute();
    return rows.map((r) => ({ skillId: r.skill_id, name: r.name, category: r.category, level: r.level, updatedAt: new Date(r.updated_at).toISOString() }));
  });

  /** Replaces the caller's self-assessed skills. Ratings are self-reported and shown as such. */
  app.put('/api/learning/my-skills', async (req) => {
    const auth = requirePermission(req, 'learning.self');
    if (!auth.employeeId) throw badRequest('Your user is not linked to an employee record.');
    const employeeId = auth.employeeId;
    const b = parse(mySkillsSchema, req.body);
    const ids = [...new Set(b.skills.map((s) => s.skillId))];
    if (ids.length !== b.skills.length) throw badRequest('Each skill can be listed once.', { skills: 'Duplicate skill' });
    if (ids.length) {
      const ok = await db.selectFrom('skills').select('id').where('company_id', '=', auth.companyId).where('id', 'in', ids).where('is_active', '=', true).execute();
      if (ok.length !== ids.length) throw badRequest('Please correct the highlighted fields.', { skills: 'One or more skills are not available' });
    }
    await db.transaction().execute(async (trx) => {
      const existing = await trx.selectFrom('employee_skills').select(['skill_id', 'level']).where('employee_id', '=', employeeId).execute();
      const prev = new Map(existing.map((e) => [e.skill_id, e.level]));
      const remove = existing.filter((e) => !ids.includes(e.skill_id)).map((e) => e.skill_id);
      if (remove.length) await trx.deleteFrom('employee_skills').where('employee_id', '=', employeeId).where('skill_id', 'in', remove).execute();
      for (const s of b.skills) {
        if (prev.get(s.skillId) === s.level) continue;
        await trx.insertInto('employee_skills').values({ company_id: auth.companyId, employee_id: employeeId, skill_id: s.skillId, level: s.level })
          .onConflict((oc) => oc.columns(['employee_id', 'skill_id']).doUpdateSet({ level: s.level, updated_at: new Date() })).execute();
      }
    });
    await writeAudit(db, req, { action: 'skills.updated', entityType: 'employee', entityId: employeeId, metadata: { count: ids.length } });
    return { ok: true };
  });

  app.get('/api/learning/skills/matrix', async (req): Promise<SkillMatrix> => {
    const auth = requirePermission(req);
    if (!auth.permissions.has('learning.read') && !auth.permissions.has('learning.manage')) throw forbidden();
    const q = parse(z.object({ departmentId: z.uuid().optional() }), req.query);
    let emps = db.selectFrom('employees as e').select(['e.id', 'e.first_name', 'e.last_name', 'e.employee_code'])
      .where(employeeScopeFilter(auth)).where('e.status', '<>', 'EXITED');
    if (q.departmentId) emps = emps.where('e.department_id', '=', q.departmentId);
    const list = await emps.orderBy('e.first_name').limit(500).execute();
    const levels = list.length ? await db.selectFrom('employee_skills').select(['employee_id', 'skill_id', 'level'])
      .where('employee_id', 'in', list.map((e) => e.id)).execute() : [];
    const used = new Set(levels.map((l) => l.skill_id));
    const skills = used.size ? await db.selectFrom('skills').select(['id', 'name']).where('company_id', '=', auth.companyId).where('id', 'in', [...used]).orderBy('name').execute() : [];
    return {
      skills,
      employees: list.map((e) => ({
        id: e.id, name: name(e.first_name, e.last_name), code: e.employee_code,
        levels: Object.fromEntries(levels.filter((l) => l.employee_id === e.id).map((l) => [l.skill_id, l.level])),
      })),
    };
  });
}
