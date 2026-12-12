import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { courseAssignmentRuleSchema, courseRuleUpdateSchema, type CourseAssignmentRule, type LearningAutomationOverview } from '@peopleos/shared';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { writeAudit } from '../lib/audit.js';
import { localParts } from '../lib/calendar.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { runLearningAutomation } from '../lib/learningAutomation.js';
import { parse } from '../lib/validate.js';

type Scoped = AuthContext & { companyId: string };
const idParam = z.object({ id: z.uuid() });

/** Learning automation settings: assignment rules, recertifying courses, run history and "run now". HR (learning.manage) only. */
export async function learningAutomationRoutes(app: FastifyInstance) {
  const { db } = app;
  const today = async (companyId: string) =>
    localParts((await db.selectFrom('companies').select('timezone').where('id', '=', companyId).executeTakeFirstOrThrow()).timezone).date;

  const ruleRows = (auth: Scoped) => db.selectFrom('course_assignment_rules as r').innerJoin('courses as c', 'c.id', 'r.course_id')
    .leftJoin('departments as d', 'd.id', 'r.department_id').leftJoin('branches as b', 'b.id', 'r.branch_id')
    .leftJoin('designations as g', 'g.id', 'r.designation_id').leftJoin('users as u', 'u.id', 'r.created_by')
    .select(['r.id', 'r.course_id', 'c.title', 'c.status as course_status', 'r.applies_to', 'r.effective_from', 'd.name as dept', 'b.name as branch',
      'g.title as desig', 'r.employment_type', 'r.due_days', 'r.is_active', 'u.full_name',
      sql<number>`(SELECT count(*) FROM course_enrollments x WHERE x.rule_id = r.id)::int`.as('assigned')])
    .where('r.company_id', '=', auth.companyId);
  const toRule = (r: Awaited<ReturnType<ReturnType<typeof ruleRows>['execute']>>[number]): CourseAssignmentRule => ({
    id: r.id, course: { id: r.course_id, title: r.title, status: r.course_status }, appliesTo: r.applies_to, effectiveFrom: r.effective_from,
    department: r.dept, branch: r.branch, designation: r.desig, employmentType: r.employment_type, dueDays: r.due_days, isActive: r.is_active,
    assignedSoFar: r.assigned, createdBy: r.full_name,
  });

  app.get('/api/learning/automation', async (req): Promise<LearningAutomationOverview> => {
    const auth = requirePermission(req, 'learning.manage');
    const day = await today(auth.companyId);
    const [rules, courses, runs] = await Promise.all([
      ruleRows(auth).orderBy('r.is_active', 'desc').orderBy('c.title').execute(),
      db.selectFrom('courses as c').select(['c.id', 'c.title', 'c.validity_months', 'c.recert_lead_days',
        // People whose latest completion expires within the lead time (what the next run would look at).
        sql<number>`(SELECT count(*) FROM (SELECT DISTINCT ON (x.employee_id) x.completed_at FROM course_enrollments x
          WHERE x.course_id = c.id AND x.status = 'COMPLETED' ORDER BY x.employee_id, x.completed_at DESC) l
          WHERE (l.completed_at + make_interval(months => c.validity_months))::date <= ${day}::date + c.recert_lead_days)::int`.as('due')])
        .where('c.company_id', '=', auth.companyId).where('c.auto_recertify', '=', true).where('c.status', '=', 'ACTIVE').orderBy('c.title').execute(),
      db.selectFrom('learning_automation_runs as a').leftJoin('users as u', 'u.id', 'a.run_by')
        .select(['a.id', 'a.run_date', 'a.trigger', 'u.full_name', 'a.recertifications', 'a.rule_assignments', 'a.created_at'])
        .where('a.company_id', '=', auth.companyId).orderBy('a.created_at', 'desc').limit(10).execute(),
    ]);
    return {
      rules: rules.map(toRule),
      recertifyingCourses: courses.map((c) => ({ id: c.id, title: c.title, validityMonths: c.validity_months!, recertLeadDays: c.recert_lead_days, dueSoon: c.due })),
      runs: runs.map((r) => ({ id: r.id, runDate: r.run_date, trigger: r.trigger, runBy: r.full_name, recertifications: r.recertifications,
        ruleAssignments: r.rule_assignments, createdAt: new Date(r.created_at).toISOString() })),
      schedule: { builtIn: app.config.SCHEDULED_JOBS, time: app.config.SCHEDULED_JOBS ? app.config.SCHEDULED_JOBS_TIME : null },
    };
  });

  app.post('/api/learning/automation/rules', async (req, reply) => {
    const auth = requirePermission(req, 'learning.manage');
    const b = parse(courseAssignmentRuleSchema, req.body);
    const course = await db.selectFrom('courses').select(['id', 'status']).where('id', '=', b.courseId).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!course) throw badRequest('Choose a course.', { courseId: 'Not found' });
    if (course.status !== 'ACTIVE') throw conflict('This course is archived.');
    // Org references must belong to this company (the composite foreign keys enforce it too).
    for (const [table, id, field] of [['departments', b.departmentId, 'departmentId'], ['branches', b.branchId, 'branchId'], ['designations', b.designationId, 'designationId']] as const) {
      if (id && !(await db.selectFrom(table).select('id').where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst())) throw badRequest('Please correct the highlighted fields.', { [field]: 'Not found' });
    }
    const row = await db.insertInto('course_assignment_rules').values({
      company_id: auth.companyId, course_id: b.courseId, applies_to: b.appliesTo, effective_from: b.effectiveFrom ?? await today(auth.companyId),
      department_id: b.departmentId ?? null, branch_id: b.branchId ?? null, designation_id: b.designationId ?? null,
      employment_type: b.employmentType ?? null, due_days: b.dueDays, created_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'learning_rule.created', entityType: 'course_assignment_rule', entityId: row.id, metadata: { courseId: b.courseId, appliesTo: b.appliesTo } });
    return reply.code(201).send({ id: row.id });
  });

  app.patch('/api/learning/automation/rules/:id', async (req) => {
    const auth = requirePermission(req, 'learning.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(courseRuleUpdateSchema, req.body);
    const res = await db.updateTable('course_assignment_rules').set({ is_active: b.isActive, due_days: b.dueDays })
      .where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (Number(res.numUpdatedRows) !== 1) throw notFound();
    await writeAudit(db, req, { action: b.isActive === false ? 'learning_rule.deactivated' : 'learning_rule.updated', entityType: 'course_assignment_rule', entityId: id, metadata: b });
    return { ok: true };
  });

  app.post('/api/learning/automation/run', async (req) => {
    const auth = requirePermission(req, 'learning.manage');
    const r = await runLearningAutomation(db, auth.companyId, await today(auth.companyId), 'MANUAL', auth.user.id);
    await writeAudit(db, req, { action: 'learning_automation.run', entityType: 'learning_automation_run', entityId: r.runId, metadata: { recertifications: r.recertifications, ruleAssignments: r.ruleAssignments } });
    return r;
  });
}
