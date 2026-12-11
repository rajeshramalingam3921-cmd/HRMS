import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;
let other: Tenant;
const c: Record<string, Client> = {};

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'talent');
  other = await createTenant(ctx.db, 'talentx');
  for (const role of ['COMPANY_ADMIN', 'HR_ADMIN', 'HR_EXECUTIVE', 'RECRUITER', 'TEAM_LEADER', 'DEPARTMENT_MANAGER', 'EMPLOYEE', 'AUDITOR']) {
    c[role] = await login(ctx.app, t.users[role]!.email);
  }
  c.OTHER = await login(ctx.app, other.users.HR_ADMIN!.email);
});
afterAll(async () => ctx.close());

describe('recruitment', () => {
  let reqId: string;
  let candId: string;

  it('requisitions need approval by someone other than the requester', async () => {
    const r = await c.RECRUITER!.post('/api/recruitment/requisitions', { title: 'Backend Engineer', departmentId: t.deptA, employmentType: 'FULL_TIME', openings: 2 });
    expect(r.status).toBe(201);
    reqId = r.body.id;
    expect((await c.RECRUITER!.post(`/api/recruitment/requisitions/${reqId}/candidates`, { fullName: 'A B', email: 'ab@example.com' })).status).toBe(409);
    expect((await c.RECRUITER!.post(`/api/recruitment/requisitions/${reqId}/action`, { action: 'approve' })).status).toBe(409); // still draft
    expect((await c.RECRUITER!.post(`/api/recruitment/requisitions/${reqId}/action`, { action: 'submit' })).status).toBe(200);
    expect((await c.RECRUITER!.post(`/api/recruitment/requisitions/${reqId}/action`, { action: 'approve' })).status).toBe(403);
    expect((await c.HR_ADMIN!.post(`/api/recruitment/requisitions/${reqId}/action`, { action: 'reject' })).status).toBe(400);
    const ok = await c.HR_ADMIN!.post(`/api/recruitment/requisitions/${reqId}/action`, { action: 'approve' });
    expect(ok.body.status).toBe('OPEN');
  });

  it('is invisible to employees and other tenants', async () => {
    expect((await c.EMPLOYEE!.get('/api/recruitment/requisitions')).status).toBe(403);
    expect((await c.OTHER!.get(`/api/recruitment/requisitions/${reqId}`)).status).toBe(404);
    expect((await c.AUDITOR!.get(`/api/recruitment/requisitions/${reqId}`)).status).toBe(200);
    expect((await c.AUDITOR!.post(`/api/recruitment/requisitions/${reqId}/candidates`, { fullName: 'X', email: 'x@example.com' })).status).toBe(403);
  });

  it('records candidates and stage changes made by people, with a reason for rejection', async () => {
    const r = await c.RECRUITER!.post(`/api/recruitment/requisitions/${reqId}/candidates`, { fullName: 'Priya Raman', email: 'priya@example.com', phone: '+91 90000 11111', source: 'REFERRAL' });
    expect(r.status).toBe(201);
    candId = r.body.id;
    const dup = await c.RECRUITER!.post(`/api/recruitment/requisitions/${reqId}/candidates`, { fullName: 'Priya R', email: 'PRIYA@example.com' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.fields.email).toBeTruthy();
    const other = (await c.RECRUITER!.post(`/api/recruitment/requisitions/${reqId}/candidates`, { fullName: 'Second Person', email: 's@example.com' })).body.id;
    expect((await c.RECRUITER!.post(`/api/recruitment/candidates/${other}/stage`, { stage: 'REJECTED' })).status).toBe(400);
    expect((await c.RECRUITER!.post(`/api/recruitment/candidates/${other}/stage`, { stage: 'REJECTED', note: 'Role needs Go experience' })).status).toBe(200);
    expect((await c.RECRUITER!.post(`/api/recruitment/candidates/${other}/stage`, { stage: 'HIRED' })).status).toBe(400);
  });

  it('interviewers see only their own interviews and submit their own feedback', async () => {
    expect((await c.RECRUITER!.post(`/api/recruitment/candidates/${candId}/interviews`, {
      roundName: 'Technical', scheduledAt: '2027-01-10T10:00:00+05:30', interviewerUserId: t.users.EMPLOYEE!.userId,
    })).status).toBe(400);
    const i = await c.RECRUITER!.post(`/api/recruitment/candidates/${candId}/interviews`, {
      roundName: 'Technical', scheduledAt: '2027-01-10T10:00:00+05:30', interviewerUserId: t.users.TEAM_LEADER!.userId,
    });
    expect(i.status).toBe(201);
    const mine = await c.TEAM_LEADER!.get('/api/recruitment/interviews/mine');
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0].candidateName).toBe('Priya Raman');
    expect((await c.TEAM_LEADER!.get(`/api/recruitment/candidates/${candId}`)).status).toBe(403);
    expect((await c.DEPARTMENT_MANAGER!.post(`/api/recruitment/interviews/${i.body.id}/feedback`, { rating: 4, recommendation: 'YES', feedback: 'x' })).status).toBe(404);
    expect((await c.TEAM_LEADER!.post(`/api/recruitment/interviews/${i.body.id}/feedback`, { rating: 4, recommendation: 'YES', feedback: 'Solid on APIs' })).status).toBe(200);
    expect((await c.TEAM_LEADER!.post(`/api/recruitment/interviews/${i.body.id}/feedback`, { rating: 5, recommendation: 'YES', feedback: 'again' })).status).toBe(409);
    const detail = await c.RECRUITER!.get(`/api/recruitment/candidates/${candId}`);
    expect(detail.body.stage).toBe('INTERVIEW');
    expect(detail.body.interviews[0].rating).toBe(4);
    expect(detail.body.history.map((h: { toStage: string }) => h.toStage)).toEqual(['APPLIED', 'INTERVIEW']);
  });

  it('offers are maker-checker and hiring needs employee.create', async () => {
    expect((await c.RECRUITER!.post(`/api/recruitment/candidates/${candId}/offers`, { annualCtc: '1200000', joiningDate: '2027-02-01' })).status).toBe(409);
    await c.RECRUITER!.post(`/api/recruitment/candidates/${candId}/stage`, { stage: 'OFFER' });
    const o = await c.RECRUITER!.post(`/api/recruitment/candidates/${candId}/offers`, { annualCtc: '1200000', joiningDate: '2027-02-01' });
    expect(o.status).toBe(201);
    expect((await c.RECRUITER!.post(`/api/recruitment/candidates/${candId}/offers`, { annualCtc: '1300000', joiningDate: '2027-02-01' })).status).toBe(409);
    expect((await c.RECRUITER!.post(`/api/recruitment/offers/${o.body.id}/action`, { action: 'approve' })).status).toBe(403);
    expect((await c.RECRUITER!.post(`/api/recruitment/offers/${o.body.id}/action`, { action: 'accept' })).status).toBe(409);
    expect((await c.HR_EXECUTIVE!.post(`/api/recruitment/offers/${o.body.id}/action`, { action: 'approve' })).status).toBe(200);
    const hireBody = { employeeCode: 'NEW1', departmentId: t.deptA, dateOfJoining: '2027-02-01' };
    expect((await c.HR_EXECUTIVE!.post(`/api/recruitment/candidates/${candId}/hire`, hireBody)).status).toBe(409); // not accepted yet
    expect((await c.RECRUITER!.post(`/api/recruitment/offers/${o.body.id}/action`, { action: 'accept' })).status).toBe(200);
    expect((await c.RECRUITER!.post(`/api/recruitment/candidates/${candId}/hire`, hireBody)).status).toBe(403);

    const tpl = await c.HR_EXECUTIVE!.post('/api/lifecycle/templates', { kind: 'ONBOARDING', name: 'Standard joiner', tasks: [
      { title: 'Laptop', assignee: 'IT', dueOffsetDays: -1 }, { title: 'Sign policies', assignee: 'EMPLOYEE', dueOffsetDays: 2 },
    ] });
    expect(tpl.status).toBe(201);
    const h = await c.HR_EXECUTIVE!.post(`/api/recruitment/candidates/${candId}/hire`, { ...hireBody, onboardingTemplateId: tpl.body.id });
    expect(h.status).toBe(201);
    const emp = await ctx.db.selectFrom('employees').select(['status', 'first_name', 'last_name', 'personal_email', 'employment_type']).where('id', '=', h.body.employeeId).executeTakeFirstOrThrow();
    expect(emp).toMatchObject({ status: 'PROBATION', first_name: 'Priya', last_name: 'Raman', personal_email: 'priya@example.com', employment_type: 'FULL_TIME' });
    // Compensation is not created from the offer: payroll enters it as a reviewed revision.
    expect((await ctx.db.selectFrom('compensation_revisions').select('id').where('employee_id', '=', h.body.employeeId).execute())).toHaveLength(0);
    const cl = await c.HR_EXECUTIVE!.get(`/api/lifecycle/checklists?employeeId=${h.body.employeeId}`);
    expect(cl.body[0]).toMatchObject({ kind: 'ONBOARDING', total: 2, done: 0 });
    const detail = await c.HR_EXECUTIVE!.get(`/api/lifecycle/checklists/${cl.body[0].id}`);
    expect(detail.body.tasks[0].dueDate).toBe('2027-01-31');
    expect((await c.RECRUITER!.post(`/api/recruitment/candidates/${candId}/stage`, { stage: 'SCREENING' })).status).toBe(409);
  });
});

describe('onboarding and offboarding', () => {
  let onTpl: string;
  let offTpl: string;

  beforeAll(async () => {
    onTpl = (await c.HR_ADMIN!.post('/api/lifecycle/templates', { kind: 'ONBOARDING', name: 'Eng onboarding', tasks: [
      { title: 'Accounts', assignee: 'HR' }, { title: 'Buddy intro', assignee: 'MANAGER' }, { title: 'Read handbook', assignee: 'EMPLOYEE' },
    ] })).body.id;
    offTpl = (await c.HR_ADMIN!.post('/api/lifecycle/templates', { kind: 'OFFBOARDING', name: 'Standard exit', tasks: [
      { title: 'Return laptop', assignee: 'IT' }, { title: 'Handover', assignee: 'MANAGER', dueOffsetDays: -3 },
    ] })).body.id;
  });

  it('assigns tasks to HR, the manager and the employee, each allowed only their own', async () => {
    expect((await c.EMPLOYEE!.post(`/api/employees/${t.employees.dev}/onboarding`, { templateId: onTpl, anchorDate: '2026-12-01' })).status).toBe(403);
    expect((await c.HR_EXECUTIVE!.post(`/api/employees/${t.employees.dev}/onboarding`, { templateId: offTpl, anchorDate: '2026-12-01' })).status).toBe(400);
    const s = await c.HR_EXECUTIVE!.post(`/api/employees/${t.employees.dev}/onboarding`, { templateId: onTpl, anchorDate: '2026-12-01' });
    expect(s.status).toBe(201);
    expect((await c.HR_EXECUTIVE!.post(`/api/employees/${t.employees.dev}/onboarding`, { templateId: onTpl, anchorDate: '2026-12-01' })).status).toBe(409);
    const mine = await c.EMPLOYEE!.get(`/api/lifecycle/checklists/${s.body.id}`);
    expect(mine.status).toBe(200);
    const [hrTask, mgrTask, empTask] = mine.body.tasks;
    expect([hrTask.canUpdate, mgrTask.canUpdate, empTask.canUpdate]).toEqual([false, false, true]);
    expect((await c.EMPLOYEE!.patch(`/api/lifecycle/tasks/${hrTask.id}`, { status: 'DONE' })).status).toBe(403);
    expect((await c.EMPLOYEE!.patch(`/api/lifecycle/tasks/${empTask.id}`, { status: 'DONE' })).status).toBe(200);
    expect((await c.DEPARTMENT_MANAGER!.patch(`/api/lifecycle/tasks/${mgrTask.id}`, { status: 'DONE' })).status).toBe(404); // not the direct manager
    expect((await c.TEAM_LEADER!.patch(`/api/lifecycle/tasks/${mgrTask.id}`, { status: 'DONE' })).status).toBe(200);
    expect((await c.RECRUITER!.get(`/api/lifecycle/checklists/${s.body.id}`)).status).toBe(404);
    await c.HR_EXECUTIVE!.patch(`/api/lifecycle/tasks/${hrTask.id}`, { status: 'NOT_APPLICABLE', note: 'Already has accounts' });
    const done = await c.EMPLOYEE!.get(`/api/lifecycle/checklists/${s.body.id}`);
    expect(done.body.status).toBe('COMPLETED');
  });

  it('an exit moves the employee to notice period and completes only when every task is done', async () => {
    expect((await c.HR_EXECUTIVE!.post(`/api/employees/${t.employees.sales}/offboarding`, { templateId: offTpl, lastWorkingDay: '2026-11-30' })).status).toBe(400);
    const s = await c.HR_EXECUTIVE!.post(`/api/employees/${t.employees.sales}/offboarding`, { templateId: offTpl, lastWorkingDay: '2026-11-30', exitReason: 'Resigned: relocation' });
    expect(s.status).toBe(201);
    const emp = await ctx.db.selectFrom('employees').select(['status', 'exit_date']).where('id', '=', t.employees.sales).executeTakeFirstOrThrow();
    expect(emp).toEqual({ status: 'NOTICE_PERIOD', exit_date: '2026-11-30' });
    expect((await c.HR_EXECUTIVE!.post(`/api/lifecycle/checklists/${s.body.id}/complete-exit`, {})).status).toBe(409);
    const d = await c.HR_EXECUTIVE!.get(`/api/lifecycle/checklists/${s.body.id}`);
    expect(d.body.tasks[1].dueDate).toBe('2026-11-27');
    for (const task of d.body.tasks) await c.HR_EXECUTIVE!.patch(`/api/lifecycle/tasks/${task.id}`, { status: 'DONE' });
    expect((await c.HR_EXECUTIVE!.post(`/api/lifecycle/checklists/${s.body.id}/complete-exit`, { revokeAccess: true })).status).toBe(403);
    expect((await c.HR_EXECUTIVE!.post(`/api/lifecycle/checklists/${s.body.id}/complete-exit`, {})).status).toBe(200);
    const after = await ctx.db.selectFrom('employees').select('status').where('id', '=', t.employees.sales).executeTakeFirstOrThrow();
    expect(after.status).toBe('EXITED');
    const events = await ctx.db.selectFrom('employment_events').select('event_type').where('employee_id', '=', t.employees.sales).orderBy('created_at').execute();
    expect(events.map((e) => e.event_type)).toEqual(['NOTICE_PERIOD', 'EXIT']);
  });

  it('cancelling an exit returns the employee to active', async () => {
    expect((await c.HR_ADMIN!.post(`/api/employees/${t.employees.lead}/offboarding`, { templateId: offTpl, lastWorkingDay: '2027-03-31', exitReason: 'Resigned' })).status).toBe(201);
    const list = await c.HR_ADMIN!.get(`/api/lifecycle/checklists?employeeId=${t.employees.lead}&kind=OFFBOARDING&status=OPEN`);
    const early = await c.HR_ADMIN!.post(`/api/lifecycle/checklists/${list.body[0].id}/complete-exit`, {});
    expect(early.status).toBe(409);
    expect((await c.HR_ADMIN!.post(`/api/lifecycle/checklists/${list.body[0].id}/cancel`, {})).status).toBe(200);
    const emp = await ctx.db.selectFrom('employees').select(['status', 'exit_date']).where('id', '=', t.employees.lead).executeTakeFirstOrThrow();
    expect(emp).toEqual({ status: 'ACTIVE', exit_date: null });
  });
});

describe('performance', () => {
  let cycleId: string;

  it('activating a cycle creates a review per employee with their manager as reviewer', async () => {
    const r = await c.HR_ADMIN!.post('/api/performance/cycles', { name: 'H2 2026', periodStart: '2026-07-01', periodEnd: '2026-12-31', selfReviewDue: '2027-01-10', managerReviewDue: '2027-01-20' });
    expect(r.status).toBe(201);
    cycleId = r.body.id;
    expect((await c.EMPLOYEE!.get('/api/performance/cycles')).body.find((x: { id: string }) => x.id === cycleId)).toBeUndefined();
    expect((await c.TEAM_LEADER!.post(`/api/performance/cycles/${cycleId}/activate`, {})).status).toBe(403);
    const a = await c.HR_ADMIN!.post(`/api/performance/cycles/${cycleId}/activate`, {});
    expect(a.body.reviews).toBeGreaterThanOrEqual(3);
  });

  it('keeps the manager assessment from the employee until it is complete', async () => {
    const mine = (await c.EMPLOYEE!.get('/api/performance/reviews/mine')).body[0];
    expect(mine).toMatchObject({ status: 'SELF_REVIEW', canSelfReview: true, reviewerName: expect.stringContaining('Lead') });
    const team = await c.TEAM_LEADER!.get('/api/performance/reviews/team');
    const devReview = team.body.find((x: { employeeId: string }) => x.employeeId === t.employees.dev);
    expect(devReview.canManagerReview).toBe(false); // waiting for self-review
    expect((await c.TEAM_LEADER!.post(`/api/performance/reviews/${mine.id}/manager`, { rating: 4, comments: 'Good' })).status).toBe(409);
    expect((await c.EMPLOYEE!.post(`/api/performance/reviews/${mine.id}/self`, { rating: 4, comments: 'Shipped the leave module' })).status).toBe(200);
    expect((await c.EMPLOYEE!.post(`/api/performance/reviews/${mine.id}/manager`, { rating: 5, comments: 'Me' })).status).toBe(403);
    expect((await c.DEPARTMENT_MANAGER!.post(`/api/performance/reviews/${mine.id}/manager`, { rating: 3, comments: 'Not reviewer' })).status).toBe(403);
    const seen = (await c.TEAM_LEADER!.get('/api/performance/reviews/team')).body.find((x: { id: string }) => x.id === mine.id);
    expect(seen).toMatchObject({ selfRating: 4, canManagerReview: true });
    expect((await c.TEAM_LEADER!.post(`/api/performance/reviews/${mine.id}/manager`, { rating: 4, comments: 'Strong delivery' })).status).toBe(200);
    const done = (await c.EMPLOYEE!.get('/api/performance/reviews/mine')).body[0];
    expect(done).toMatchObject({ status: 'COMPLETED', managerRating: 4, managerComments: 'Strong delivery' });
    expect((await c.EMPLOYEE!.post(`/api/performance/reviews/${mine.id}/acknowledge`, {})).status).toBe(200);
    // Pay is never changed by a rating.
    expect((await ctx.db.selectFrom('compensation_revisions').select('id').where('employee_id', '=', t.employees.dev).execute())).toHaveLength(0);
  });

  it('goals: own, by managers within scope, never outside it', async () => {
    expect((await c.EMPLOYEE!.post('/api/performance/goals', { title: 'Learn Rust', cycleId })).status).toBe(201);
    expect((await c.TEAM_LEADER!.post('/api/performance/goals', { title: 'Own the payroll API', employeeId: t.employees.dev, weight: 40 })).status).toBe(201);
    expect((await c.TEAM_LEADER!.post('/api/performance/goals', { title: 'x', employeeId: t.employees.sales })).status).toBe(403);
    expect((await c.EMPLOYEE!.get(`/api/performance/goals?employeeId=${t.employees.lead}`)).status).toBe(404);
    const goals = (await c.EMPLOYEE!.get('/api/performance/goals')).body;
    expect(goals).toHaveLength(2);
    expect((await c.EMPLOYEE!.patch(`/api/performance/goals/${goals[0].id}`, { progress: 60 })).status).toBe(200);
    expect((await c.TEAM_LEADER!.get('/api/performance/goals?team=true')).body.length).toBe(2);
  });
});

describe('helpdesk', () => {
  let ticketId: string;

  it('employees raise tickets with an SLA due date and see only their own', async () => {
    const r = await c.EMPLOYEE!.post('/api/helpdesk/tickets', { category: 'PAYROLL', subject: 'Payslip question', description: 'My HRA looks different this month.' });
    expect(r.status).toBe(201);
    ticketId = r.body.id;
    const row = await ctx.db.selectFrom('helpdesk_tickets').select(['due_at', 'created_at']).where('id', '=', ticketId).executeTakeFirstOrThrow();
    expect(new Date(row.due_at).getTime() - new Date(row.created_at).getTime()).toBeGreaterThan(71 * 3600_000);
    expect((await c.RECRUITER!.get(`/api/helpdesk/tickets/${ticketId}`)).status).toBe(404);
    expect((await c.EMPLOYEE!.get('/api/helpdesk/tickets?view=queue')).status).toBe(403);
    expect((await c.OTHER!.get(`/api/helpdesk/tickets/${ticketId}`)).status).toBe(404);
  });

  it('internal notes stay internal; replies reopen waiting tickets', async () => {
    expect((await c.EMPLOYEE!.post(`/api/helpdesk/tickets/${ticketId}/comments`, { body: 'x', isInternal: true })).status).toBe(403);
    await c.HR_EXECUTIVE!.post(`/api/helpdesk/tickets/${ticketId}/comments`, { body: 'Check the revision dated 1 Nov', isInternal: true });
    await c.HR_EXECUTIVE!.post(`/api/helpdesk/tickets/${ticketId}/comments`, { body: 'Your revision took effect this month.' });
    const seen = await c.EMPLOYEE!.get(`/api/helpdesk/tickets/${ticketId}`);
    expect(seen.body.comments).toHaveLength(1);
    expect(seen.body.status).toBe('IN_PROGRESS');
    expect(seen.body.firstResponseAt).toBeTruthy();
    expect((await c.HR_EXECUTIVE!.get(`/api/helpdesk/tickets/${ticketId}`)).body.comments).toHaveLength(2);
    expect((await c.EMPLOYEE!.patch(`/api/helpdesk/tickets/${ticketId}`, { status: 'CLOSED' })).status).toBe(403);
    expect((await c.HR_EXECUTIVE!.patch(`/api/helpdesk/tickets/${ticketId}`, { assigneeUserId: t.users.EMPLOYEE!.userId })).status).toBe(400);
    expect((await c.HR_EXECUTIVE!.patch(`/api/helpdesk/tickets/${ticketId}`, { assigneeUserId: t.users.HR_ADMIN!.userId, status: 'RESOLVED' })).status).toBe(200);
    await c.EMPLOYEE!.post(`/api/helpdesk/tickets/${ticketId}/comments`, { body: 'Still unclear, sorry' });
    const back = await c.HR_ADMIN!.get(`/api/helpdesk/tickets/${ticketId}`);
    expect(back.body).toMatchObject({ status: 'IN_PROGRESS', resolvedAt: null, assigneeName: expect.stringContaining('HR_ADMIN') });
    expect((await c.HR_ADMIN!.get('/api/helpdesk/tickets?view=assigned')).body.map((x: { id: string }) => x.id)).toContain(ticketId);
  });
});

describe('announcements and policies', () => {
  it('department announcements reach only that department', async () => {
    expect((await c.EMPLOYEE!.post('/api/announcements', { title: 'x', body: 'y' })).status).toBe(403);
    await c.HR_ADMIN!.post('/api/announcements', { title: 'Sales offsite', body: 'Friday', departmentId: t.deptB });
    await c.HR_ADMIN!.post('/api/announcements', { title: 'Office closed Monday', body: 'Maintenance', pinned: true });
    const seen = (await c.EMPLOYEE!.get('/api/announcements')).body.map((a: { title: string }) => a.title);
    expect(seen).toEqual(['Office closed Monday']);
  });

  it('policies are versioned; drafts are hidden; acknowledgement is per version', async () => {
    const p = await c.HR_ADMIN!.post('/api/policies', { title: 'Leave policy', category: 'LEAVE', requiresAck: true, draftBody: 'Casual leave: 12 days a year.' });
    expect(p.status).toBe(201);
    expect((await c.EMPLOYEE!.get(`/api/policies/${p.body.id}`)).status).toBe(404);
    expect((await c.HR_ADMIN!.post(`/api/policies/${p.body.id}/publish`, { effectiveFrom: '2027-01-01' })).body.version).toBe(1);
    expect((await c.HR_ADMIN!.post(`/api/policies/${p.body.id}/publish`, { effectiveFrom: '2027-01-01' })).status).toBe(409);
    const v1 = await c.EMPLOYEE!.get(`/api/policies/${p.body.id}`);
    expect(v1.body).toMatchObject({ body: 'Casual leave: 12 days a year.', acknowledged: false });
    expect(v1.body.draftBody).toBeUndefined();
    await c.EMPLOYEE!.post(`/api/policies/${p.body.id}/acknowledge`, {});
    expect((await c.EMPLOYEE!.get(`/api/policies/${p.body.id}`)).body.acknowledged).toBe(true);
    await c.HR_ADMIN!.patch(`/api/policies/${p.body.id}`, { draftBody: 'Casual leave: 14 days a year.' });
    expect((await c.EMPLOYEE!.get(`/api/policies/${p.body.id}`)).body.body).toBe('Casual leave: 12 days a year.');
    await c.HR_ADMIN!.post(`/api/policies/${p.body.id}/publish`, { effectiveFrom: '2027-04-01', changeNote: 'Two more days' });
    const v2 = await c.EMPLOYEE!.get(`/api/policies/${p.body.id}`);
    expect(v2.body).toMatchObject({ currentVersion: 2, acknowledged: false, body: 'Casual leave: 14 days a year.' });
    expect(v2.body.versions).toHaveLength(2);
    await expect(sql`UPDATE policy_versions SET body = 'tampered' WHERE policy_id = ${p.body.id}`.execute(ctx.db)).rejects.toThrow(/append-only/);
  });
});
