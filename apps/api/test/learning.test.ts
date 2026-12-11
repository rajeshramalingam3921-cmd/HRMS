import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;
let other: Tenant;
const c: Record<string, Client> = {};
let courseId: string;
let mandatoryId: string;

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'learn');
  other = await createTenant(ctx.db, 'learnx');
  for (const role of ['HR_ADMIN', 'HR_EXECUTIVE', 'DEPARTMENT_MANAGER', 'TEAM_LEADER', 'EMPLOYEE', 'AUDITOR', 'PAYROLL_MANAGER']) {
    c[role] = await login(ctx.app, t.users[role]!.email);
  }
  c.OTHER = await login(ctx.app, other.users.HR_ADMIN!.email);
});
afterAll(async () => ctx.close());

describe('courses', () => {
  it('only learning managers maintain the catalog', async () => {
    expect((await c.EMPLOYEE!.post('/api/learning/courses', { title: 'X', category: 'OTHER', delivery: 'ONLINE' })).status).toBe(403);
    expect((await c.HR_ADMIN!.post('/api/learning/courses', { title: 'Bad', category: 'OTHER', delivery: 'ONLINE', url: 'javascript:alert(1)' })).status).toBe(400);
    const a = await c.HR_ADMIN!.post('/api/learning/courses', { title: 'Secure coding', category: 'TECHNICAL', delivery: 'ONLINE', url: 'https://learn.example.com/sc', durationHours: 3 });
    expect(a.status).toBe(201);
    courseId = a.body.id;
    const m = await c.HR_ADMIN!.post('/api/learning/courses', { title: 'POSH awareness', category: 'COMPLIANCE', delivery: 'VIRTUAL', isMandatory: true, validityMonths: 12 });
    mandatoryId = m.body.id;
    expect((await c.HR_ADMIN!.post('/api/learning/courses', { title: 'secure coding ', category: 'OTHER', delivery: 'ONLINE' })).status).toBe(201); // case differs: allowed
    expect((await c.HR_ADMIN!.post('/api/learning/courses', { title: 'Secure coding', category: 'OTHER', delivery: 'ONLINE' })).status).toBe(409);
    const list = await c.EMPLOYEE!.get('/api/learning/courses');
    expect(list.body[0].title).toBe('POSH awareness'); // mandatory first
    expect((await c.OTHER!.get('/api/learning/courses')).body).toHaveLength(0);
    expect((await c.PAYROLL_MANAGER!.get('/api/learning/courses')).status).toBe(200); // self-service
  });

  it('archived courses disappear for employees and refuse enrollment', async () => {
    const x = await c.HR_ADMIN!.post('/api/learning/courses', { title: 'Old course', category: 'OTHER', delivery: 'CLASSROOM' });
    await c.HR_ADMIN!.patch(`/api/learning/courses/${x.body.id}`, { status: 'ARCHIVED' });
    expect((await c.EMPLOYEE!.get('/api/learning/courses')).body.map((k: { id: string }) => k.id)).not.toContain(x.body.id);
    expect((await c.EMPLOYEE!.post(`/api/learning/courses/${x.body.id}/enroll`)).status).toBe(409);
  });
});

describe('enrollments', () => {
  let selfId: string;
  let assignedId: string;

  it('employees self-enroll once', async () => {
    const r = await c.EMPLOYEE!.post(`/api/learning/courses/${courseId}/enroll`);
    expect(r.status).toBe(201);
    selfId = r.body.id;
    expect((await c.EMPLOYEE!.post(`/api/learning/courses/${courseId}/enroll`)).status).toBe(409);
  });

  it('managers assign within their scope only; HR company-wide', async () => {
    const out = await c.TEAM_LEADER!.post(`/api/learning/courses/${mandatoryId}/assign`, { employeeIds: [t.employees.sales], dueDate: '2026-01-31' });
    expect(out.status).toBe(400);
    expect((await c.TEAM_LEADER!.post(`/api/learning/courses/${mandatoryId}/assign`, { employeeIds: [t.employees.lead] })).status).toBe(400); // self
    const ok = await c.TEAM_LEADER!.post(`/api/learning/courses/${mandatoryId}/assign`, { employeeIds: [t.employees.dev], dueDate: '2026-01-31' });
    expect(ok.body).toEqual({ assigned: 1, skipped: 0 });
    const hr = await c.HR_ADMIN!.post(`/api/learning/courses/${mandatoryId}/assign`, { employeeIds: [t.employees.dev, t.employees.sales] });
    expect(hr.body).toEqual({ assigned: 1, skipped: 1 });
    expect((await c.EMPLOYEE!.post(`/api/learning/courses/${mandatoryId}/assign`, { employeeIds: [t.employees.sales] })).status).toBe(403);
    expect((await c.AUDITOR!.post(`/api/learning/courses/${mandatoryId}/assign`, { employeeIds: [t.employees.sales] })).status).toBe(403);
    expect((await c.OTHER!.post(`/api/learning/courses/${mandatoryId}/assign`, { employeeIds: [t.employees.sales] })).status).toBe(404);
    const mine = await c.EMPLOYEE!.get('/api/learning/enrollments');
    const a = mine.body.find((e: { courseId: string }) => e.courseId === mandatoryId);
    assignedId = a.id;
    expect(a).toMatchObject({ source: 'ASSIGNED', overdue: true, canProgress: true, canCancel: false, canConfirm: false });
    const notes = await ctx.db.selectFrom('notifications').select('title').where('user_id', '=', t.users.EMPLOYEE!.userId).execute();
    expect(notes.some((n) => n.title.includes('POSH awareness'))).toBe(true);
  });

  it('team views follow data scope', async () => {
    const lead = await c.TEAM_LEADER!.get('/api/learning/enrollments?view=team');
    expect(lead.body.every((e: { employeeId: string }) => e.employeeId === t.employees.dev)).toBe(true);
    expect((await c.EMPLOYEE!.get('/api/learning/enrollments?view=team')).status).toBe(403);
    const aud = await c.AUDITOR!.get('/api/learning/enrollments?view=team');
    expect(aud.body.length).toBe(3);
    expect(aud.body.every((e: { canProgress: boolean; canCancel: boolean }) => !e.canProgress && !e.canCancel)).toBe(true);
    expect((await c.AUDITOR!.patch(`/api/learning/enrollments/${assignedId}`, { action: 'cancel' })).status).toBe(403);
    const overdue = await c.HR_ADMIN!.get('/api/learning/enrollments?view=team&status=overdue');
    expect(overdue.body).toHaveLength(1);
  });

  it('completion is confirmed by someone other than the person who recorded it', async () => {
    expect((await c.EMPLOYEE!.patch(`/api/learning/enrollments/${assignedId}`, { action: 'cancel' })).status).toBe(403); // assigned, not self
    expect((await c.EMPLOYEE!.patch(`/api/learning/enrollments/${assignedId}`, { action: 'start' })).status).toBe(200);
    expect((await c.EMPLOYEE!.patch(`/api/learning/enrollments/${assignedId}`, { action: 'complete', note: 'Attended session' })).status).toBe(200);
    expect((await c.EMPLOYEE!.patch(`/api/learning/enrollments/${assignedId}`, { action: 'confirm' })).status).toBe(403);
    expect((await c.EMPLOYEE!.patch(`/api/learning/enrollments/${assignedId}`, { action: 'complete' })).status).toBe(409);
    expect((await c.TEAM_LEADER!.patch(`/api/learning/enrollments/${assignedId}`, { action: 'confirm' })).status).toBe(200);
    expect((await c.HR_ADMIN!.patch(`/api/learning/enrollments/${assignedId}`, { action: 'confirm' })).status).toBe(409);
    const e = (await c.EMPLOYEE!.get('/api/learning/enrollments')).body.find((x: { id: string }) => x.id === assignedId);
    expect(e.status).toBe('COMPLETED');
    expect(e.validUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/); // 12-month validity
    expect(e.confirmedByName).toBeTruthy();
  });

  it('a manager who records completion cannot also confirm it', async () => {
    const r = await c.HR_ADMIN!.post(`/api/learning/courses/${courseId}/assign`, { employeeIds: [t.employees.sales] });
    expect(r.body.assigned).toBe(1);
    const row = (await c.HR_ADMIN!.get('/api/learning/enrollments?view=team')).body.find((x: { employeeId: string; courseId: string }) => x.employeeId === t.employees.sales && x.courseId === courseId);
    expect((await c.HR_ADMIN!.patch(`/api/learning/enrollments/${row.id}`, { action: 'complete' })).status).toBe(200);
    expect((await c.HR_ADMIN!.patch(`/api/learning/enrollments/${row.id}`, { action: 'confirm' })).status).toBe(403);
    expect((await c.HR_EXECUTIVE!.patch(`/api/learning/enrollments/${row.id}`, { action: 'confirm' })).status).toBe(200);
  });

  it('employees may drop a course they enrolled in themselves', async () => {
    expect((await c.EMPLOYEE!.patch(`/api/learning/enrollments/${selfId}`, { action: 'cancel' })).status).toBe(200);
    expect((await c.EMPLOYEE!.post(`/api/learning/courses/${courseId}/enroll`)).status).toBe(201); // can re-enroll
    expect((await c.OTHER!.patch(`/api/learning/enrollments/${selfId}`, { action: 'start' })).status).toBe(404);
  });
});

describe('certifications', () => {
  let certId: string;
  it('owners add, HR verifies — never their own', async () => {
    expect((await c.EMPLOYEE!.post('/api/learning/certifications', { name: 'AWS SA', issuer: 'AWS', issuedOn: '2026-05-01', expiresOn: '2026-04-01' })).status).toBe(400);
    const r = await c.EMPLOYEE!.post('/api/learning/certifications', { name: 'AWS SA', issuer: 'AWS', issuedOn: '2025-05-01', expiresOn: '2027-01-15' });
    expect(r.status).toBe(201);
    certId = r.body.id;
    expect((await c.EMPLOYEE!.post('/api/learning/certifications', { employeeId: t.employees.sales, name: 'X', issuer: 'Y', issuedOn: '2025-01-01' })).status).toBe(403);
    expect((await c.EMPLOYEE!.post(`/api/learning/certifications/${certId}/review`, { decision: 'VERIFIED' })).status).toBe(403);
    expect((await c.HR_ADMIN!.post(`/api/learning/certifications/${certId}/review`, { decision: 'REJECTED' })).status).toBe(400);
    const queue = await c.HR_ADMIN!.get('/api/learning/certifications?view=review');
    expect(queue.body.map((k: { id: string }) => k.id)).toContain(certId);
    expect((await c.HR_ADMIN!.post(`/api/learning/certifications/${certId}/review`, { decision: 'VERIFIED' })).status).toBe(200);
    expect((await c.HR_EXECUTIVE!.post(`/api/learning/certifications/${certId}/review`, { decision: 'VERIFIED' })).status).toBe(409);
    const mine = await c.EMPLOYEE!.get('/api/learning/certifications');
    expect(mine.body[0]).toMatchObject({ status: 'VERIFIED', expiry: expect.stringMatching(/VALID|EXPIRING|EXPIRED/) });
  });

  it('editing sends a certification back for verification; others cannot edit', async () => {
    expect((await c.TEAM_LEADER!.put(`/api/learning/certifications/${certId}`, { name: 'Hacked', issuer: 'AWS', issuedOn: '2025-05-01' })).status).toBe(403);
    expect((await c.OTHER!.put(`/api/learning/certifications/${certId}`, { name: 'Hacked', issuer: 'AWS', issuedOn: '2025-05-01' })).status).toBe(404);
    expect((await c.EMPLOYEE!.put(`/api/learning/certifications/${certId}`, { name: 'AWS SA Pro', issuer: 'AWS', issuedOn: '2025-05-01' })).status).toBe(200);
    expect((await c.EMPLOYEE!.get('/api/learning/certifications')).body[0]).toMatchObject({ status: 'PENDING', verifiedByName: null, expiry: 'NONE' });
  });

  it('an HR user cannot verify their own certification', async () => {
    const hrEmp = await ctx.db.insertInto('employees').values({ company_id: t.companyId, employee_code: 'HR1', first_name: 'Hr', user_id: t.users.HR_ADMIN!.userId,
      employment_type: 'FULL_TIME', status: 'ACTIVE', date_of_joining: '2024-01-01' }).returning('id').executeTakeFirstOrThrow();
    const hr = await login(ctx.app, t.users.HR_ADMIN!.email);
    const k = await hr.post('/api/learning/certifications', { name: 'SHRM', issuer: 'SHRM', issuedOn: '2025-01-01' });
    expect((await hr.post(`/api/learning/certifications/${k.body.id}/review`, { decision: 'VERIFIED' })).status).toBe(403);
    expect((await hr.get('/api/learning/certifications?view=review')).body.map((x: { id: string }) => x.id)).not.toContain(k.body.id);
    await ctx.db.updateTable('employees').set({ user_id: null }).where('id', '=', hrEmp.id).execute();
  });
});

describe('skills', () => {
  it('catalog is managed by HR; employees self-rate active skills; matrix follows scope', async () => {
    expect((await c.EMPLOYEE!.post('/api/learning/skills', { name: 'TypeScript' })).status).toBe(403);
    const ts = await c.HR_ADMIN!.post('/api/learning/skills', { name: 'TypeScript', category: 'Engineering' });
    const sql = await c.HR_ADMIN!.post('/api/learning/skills', { name: 'SQL', category: 'Engineering' });
    expect((await c.HR_ADMIN!.post('/api/learning/skills', { name: 'typescript' })).status).toBe(409);
    const otherSkill = await c.OTHER!.post('/api/learning/skills', { name: 'Go' });
    expect((await c.EMPLOYEE!.put('/api/learning/my-skills', { skills: [{ skillId: otherSkill.body.id, level: 2 }] })).status).toBe(400);
    expect((await c.EMPLOYEE!.put('/api/learning/my-skills', { skills: [{ skillId: ts.body.id, level: 5 }] })).status).toBe(400);
    expect((await c.EMPLOYEE!.put('/api/learning/my-skills', { skills: [{ skillId: ts.body.id, level: 3 }, { skillId: sql.body.id, level: 2 }] })).status).toBe(200);
    expect((await c.EMPLOYEE!.put('/api/learning/my-skills', { skills: [{ skillId: ts.body.id, level: 4 }] })).status).toBe(200);
    const mine = await c.EMPLOYEE!.get('/api/learning/my-skills');
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0]).toMatchObject({ name: 'TypeScript', level: 4 });
    const m = await c.TEAM_LEADER!.get('/api/learning/skills/matrix');
    expect(m.body.employees.map((e: { id: string }) => e.id).sort()).toEqual([t.employees.lead, t.employees.dev].sort());
    expect(m.body.employees.find((e: { id: string }) => e.id === t.employees.dev).levels[ts.body.id]).toBe(4);
    expect((await c.EMPLOYEE!.get('/api/learning/skills/matrix')).status).toBe(403);
    await c.HR_ADMIN!.patch(`/api/learning/skills/${sql.body.id}`, { isActive: false });
    expect((await c.EMPLOYEE!.get('/api/learning/skills')).body.map((s: { name: string }) => s.name)).toEqual(['TypeScript']);
  });
});

describe('dashboard and report', () => {
  it('shows learning counts to learning readers and exports the training report within scope', async () => {
    const d = await c.HR_ADMIN!.get('/api/dashboard/summary');
    expect(d.body.learning).toMatchObject({ overdueCourses: expect.any(Number), pendingVerifications: expect.any(Number) });
    expect((await c.PAYROLL_MANAGER!.get('/api/dashboard/summary')).body.learning).toBeNull();
    const r = await ctx.app.inject({ method: 'GET', url: '/api/reports/training.csv', headers: { cookie: c.AUDITOR!.cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('POSH awareness');
    expect(r.body).toContain('Self-enrolled');
    const p = await ctx.app.inject({ method: 'GET', url: '/api/reports/training.csv', headers: { cookie: c.PAYROLL_MANAGER!.cookie } });
    expect(p.statusCode).toBe(404);
  });
});
