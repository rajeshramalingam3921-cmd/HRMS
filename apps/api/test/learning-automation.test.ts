import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { localParts } from '../src/lib/calendar.js';
import { runLearningAutomation } from '../src/lib/learningAutomation.js';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant, other: Tenant;
let hr: Client, emp: Client;
let recertCourse: string, ruleCourse: string;
const today = localParts('Asia/Kolkata').date;

const enrollments = (courseId: string, employeeId?: string) => {
  let q = ctx.db.selectFrom('course_enrollments').selectAll().where('course_id', '=', courseId);
  if (employeeId) q = q.where('employee_id', '=', employeeId);
  return q.orderBy('created_at').execute();
};
const completed = (courseId: string, employeeId: string, monthsAgo: number) => ctx.db.insertInto('course_enrollments').values({
  company_id: t.companyId, course_id: courseId, employee_id: employeeId, source: 'ASSIGNED', status: 'COMPLETED',
  completed_at: sql<Date>`now() - make_interval(months => ${monthsAgo}) - interval '1 day'` as never, created_at: sql<Date>`now() - make_interval(months => ${monthsAgo + 1})` as never,
}).execute();
const run = () => hr.post('/api/learning/automation/run', {});

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'la');
  other = await createTenant(ctx.db, 'laB');
  hr = await login(ctx.app, t.users.HR_ADMIN!.email);
  emp = await login(ctx.app, t.users.EMPLOYEE!.email);
});
afterAll(async () => ctx.close());

describe('learning automation', () => {
  it('is HR-only and recertification needs a validity period', async () => {
    expect((await emp.get('/api/learning/automation')).status).toBe(403);
    expect((await emp.post('/api/learning/automation/run', {})).status).toBe(403);
    const bad = await hr.post('/api/learning/courses', { title: 'No validity', category: 'COMPLIANCE', delivery: 'ONLINE', autoRecertify: true });
    expect(bad.status).toBe(400);
    const c = await hr.post('/api/learning/courses', { title: 'Fire safety', category: 'COMPLIANCE', delivery: 'ONLINE', isMandatory: true, validityMonths: 12, autoRecertify: true, recertLeadDays: 30 });
    expect(c.status).toBe(201);
    recertCourse = c.body.id;
    expect((await hr.patch(`/api/learning/courses/${recertCourse}`, { validityMonths: null })).status).toBe(400);
  });

  it('a partial course update keeps fields it does not mention', async () => {
    expect((await hr.patch(`/api/learning/courses/${recertCourse}`, { recertLeadDays: 45 })).status).toBe(200);
    const row = await ctx.db.selectFrom('courses').select(['is_mandatory', 'auto_recertify', 'recert_lead_days']).where('id', '=', recertCourse).executeTakeFirstOrThrow();
    expect(row).toEqual({ is_mandatory: true, auto_recertify: true, recert_lead_days: 45 });
  });

  it('re-assigns before expiry, once, and never re-creates a cancelled re-assignment', async () => {
    await completed(recertCourse, t.employees.dev, 11);     // expires in < 45 days → due
    await completed(recertCourse, t.employees.lead, 2);     // valid for months → not due
    await completed(recertCourse, t.employees.sales, 14);   // already expired → due today
    await completed(recertCourse, t.employees.manager, 11);
    await ctx.db.updateTable('employees').set({ status: 'EXITED', exit_date: today }).where('id', '=', t.employees.manager).execute();

    const r1 = await run();
    expect(r1.body).toMatchObject({ recertifications: 2, ruleAssignments: 0 });
    const devNew = (await enrollments(recertCourse, t.employees.dev)).find((e) => e.status === 'ASSIGNED')!;
    expect(devNew).toMatchObject({ auto_reason: 'RECERTIFICATION', assigned_by: null });
    expect(devNew.due_date! > today).toBe(true);
    expect((await enrollments(recertCourse, t.employees.sales)).find((e) => e.status === 'ASSIGNED')!.due_date).toBe(today);
    expect((await enrollments(recertCourse, t.employees.manager)).length).toBe(1);
    expect((await emp.get('/api/learning/enrollments?view=mine')).body.find((e: any) => e.id === devNew.id).autoReason).toBe('RECERTIFICATION');

    expect((await run()).body.recertifications).toBe(0);
    expect((await hr.patch(`/api/learning/enrollments/${devNew.id}`, { action: 'cancel', note: 'Covered by external course' })).status).toBe(200);
    expect((await run()).body.recertifications).toBe(0);
    // A concurrent second run creates nothing extra.
    const [a, b] = await Promise.all([runLearningAutomation(ctx.db, t.companyId, today, 'SCHEDULED', null), runLearningAutomation(ctx.db, t.companyId, today, 'SCHEDULED', null)]);
    expect(a.recertifications + b.recertifications).toBe(0);
  });

  it('assigns by rule to everyone matching, or only to new joiners', async () => {
    const c = await hr.post('/api/learning/courses', { title: 'Secure coding', category: 'TECHNICAL', delivery: 'ONLINE' });
    ruleCourse = c.body.id;
    const otherDept = (await ctx.db.selectFrom('departments').select('id').where('company_id', '=', other.companyId).executeTakeFirstOrThrow()).id;
    expect((await hr.post('/api/learning/automation/rules', { courseId: ruleCourse, departmentId: otherDept })).status).toBe(400);

    const everyone = await hr.post('/api/learning/automation/rules', { courseId: ruleCourse, appliesTo: 'EVERYONE', departmentId: t.deptA, dueDays: 14 });
    expect(everyone.status).toBe(201);
    const r = await run();
    expect(r.body.ruleAssignments).toBe(2); // lead and dev; manager has exited
    const rows = await enrollments(ruleCourse);
    expect(rows.every((x) => x.auto_reason === 'RULE' && x.rule_id === everyone.body.id)).toBe(true);
    expect((await run()).body.ruleAssignments).toBe(0);

    // Cancelling a rule assignment is respected.
    await hr.patch(`/api/learning/enrollments/${rows[0]!.id}`, { action: 'cancel' });
    expect((await run()).body.ruleAssignments).toBe(0);
    await hr.patch(`/api/learning/automation/rules/${everyone.body.id}`, { isActive: false });

    const joiners = await hr.post('/api/learning/automation/rules', { courseId: recertCourse, appliesTo: 'NEW_JOINERS' });
    expect((await run()).body.ruleAssignments).toBe(0); // everyone joined before today
    const fresh = (await ctx.db.insertInto('employees').values({
      company_id: t.companyId, employee_code: 'N1', first_name: 'New', last_name: 'Joiner', department_id: t.deptB, branch_id: t.branch,
      designation_id: t.designation, employment_type: 'FULL_TIME', status: 'PROBATION', date_of_joining: today,
    }).returning('id').executeTakeFirstOrThrow()).id;
    expect((await run()).body.ruleAssignments).toBe(1);
    expect((await enrollments(recertCourse, fresh))[0]).toMatchObject({ auto_reason: 'RULE', rule_id: joiners.body.id });

    const overview = (await hr.get('/api/learning/automation')).body;
    expect(overview.rules.find((x: any) => x.id === everyone.body.id)).toMatchObject({ isActive: false, assignedSoFar: 2, department: 'Engineering' });
    expect(overview.recertifyingCourses[0]).toMatchObject({ title: 'Fire safety', validityMonths: 12 });
    expect(overview.runs.length).toBeGreaterThan(3);
    await expect(sql`DELETE FROM course_assignment_rules WHERE id = ${joiners.body.id}`.execute(ctx.db)).rejects.toThrow(/deactivated, not deleted/);
  });
});
