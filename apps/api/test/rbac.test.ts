import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createTenant, login, setupApp, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;
const as = (role: string) => login(ctx.app, t.users[role]!.email);
const ids = (r: { body: any }) => r.body.items.map((e: any) => e.id).sort();

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'rbac');
});
afterAll(async () => ctx.close());

describe('record scope', () => {
  it('employee sees only their own record', async () => {
    const c = await as('EMPLOYEE');
    expect(ids(await c.get('/api/employees'))).toEqual([t.employees.dev]);
    expect((await c.get(`/api/employees/${t.employees.lead}`)).status).toBe(404);
    const self = await c.get(`/api/employees/${t.employees.dev}`);
    expect(self.status).toBe(200);
    expect(self.body.sensitive).not.toBeNull(); // own personal data
    expect(self.body.canEdit).toBe(false);
  });

  it('team leader sees self and direct/indirect reports only', async () => {
    const c = await as('TEAM_LEADER');
    expect(ids(await c.get('/api/employees'))).toEqual([t.employees.dev, t.employees.lead].sort());
    expect((await c.get(`/api/employees/${t.employees.manager}`)).status).toBe(404);
    const dev = await c.get(`/api/employees/${t.employees.dev}`);
    expect(dev.body.sensitive).toBeNull(); // no sensitive permission
  });

  it('department manager sees their department only', async () => {
    const c = await as('DEPARTMENT_MANAGER');
    expect(ids(await c.get('/api/employees'))).toEqual([t.employees.dev, t.employees.lead, t.employees.manager].sort());
    expect((await c.get(`/api/employees/${t.employees.sales}`)).status).toBe(404);
    const dash = await c.get('/api/dashboard/summary');
    expect(dash.body.headcount.total).toBe(3);
    expect(dash.body.scope).toBe('department');
  });

  it('users without an employee record and a self scope see nothing', async () => {
    const c = await as('RECRUITER');
    expect((await c.get('/api/employees')).body.total).toBe(0);
  });
});

describe('field-level restrictions', () => {
  it('payroll manager and auditor cannot read personal data', async () => {
    for (const role of ['PAYROLL_MANAGER', 'AUDITOR']) {
      const r = await (await as(role)).get(`/api/employees/${t.employees.dev}`);
      expect(r.status).toBe(200);
      expect(r.body.sensitive, role).toBeNull();
      expect(JSON.stringify(r.body)).not.toContain('1990-05-01');
    }
  });

  it('HR executive can read but not change personal data', async () => {
    const c = await as('HR_EXECUTIVE');
    const r = await c.get(`/api/employees/${t.employees.dev}`);
    expect(r.body.sensitive.dateOfBirth).toBe('1990-05-01');
    const w = await c.patch(`/api/employees/${t.employees.dev}`, { version: r.body.version, personalPhone: '+91 11111 11111' });
    expect(w.status).toBe(403);
    const ok = await c.patch(`/api/employees/${t.employees.dev}`, { version: r.body.version, workPhone: '+91 80 1234 5678' });
    expect(ok.status).toBe(200);
  });

  it('viewing another employee personal data is audited', async () => {
    const c = await as('HR_ADMIN');
    await c.get(`/api/employees/${t.employees.sales}`);
    const row = await ctx.db.selectFrom('audit_logs').select('id')
      .where('action', '=', 'employee.sensitive_viewed').where('entity_id', '=', t.employees.sales).executeTakeFirst();
    expect(row).toBeDefined();
  });
});

describe('action permissions', () => {
  const newEmp = { employeeCode: 'N1', firstName: 'New', employmentType: 'FULL_TIME', status: 'ACTIVE', dateOfJoining: '2025-02-01' };

  it('non-HR roles cannot create or edit employees', async () => {
    for (const role of ['EMPLOYEE', 'TEAM_LEADER', 'DEPARTMENT_MANAGER', 'AUDITOR', 'PAYROLL_MANAGER', 'RECRUITER']) {
      const c = await as(role);
      expect((await c.post('/api/employees', newEmp)).status, role).toBe(403);
      expect((await c.patch(`/api/employees/${t.employees.dev}`, { version: 1, firstName: 'X' })).status, role).toBe(403);
      expect((await c.post('/api/departments', { name: 'X', code: 'X' })).status, role).toBe(403);
    }
  });

  it('only audit-permitted roles can read the audit log', async () => {
    expect((await (await as('EMPLOYEE')).get('/api/audit-logs')).status).toBe(403);
    expect((await (await as('HR_EXECUTIVE')).get('/api/audit-logs')).status).toBe(403);
    expect((await (await as('AUDITOR')).get('/api/audit-logs')).status).toBe(200);
  });

  it('employees cannot read the dashboard', async () => {
    expect((await (await as('EMPLOYEE')).get('/api/dashboard/summary')).status).toBe(403);
  });
});

describe('employee workflow', () => {
  it('creates, updates with optimistic locking, records timeline and audit', async () => {
    const hr = await as('HR_ADMIN');
    const created = await hr.post('/api/employees', {
      employeeCode: 'h100', firstName: 'Priya', lastName: 'Sharma', workEmail: 'priya.h100@test.local',
      employmentType: 'FULL_TIME', status: 'PROBATION', dateOfJoining: '2025-03-01', departmentId: t.deptA,
      managerId: t.employees.lead, personalPhone: '+91 98765 43210',
      emergencyContacts: [{ name: 'Ravi Sharma', relationship: 'Father', phone: '+91 90000 11111' }],
    });
    expect(created.status).toBe(201);
    const id = created.body.id;

    const dup = await hr.post('/api/employees', { employeeCode: 'H100', firstName: 'Dup', employmentType: 'FULL_TIME', status: 'ACTIVE', dateOfJoining: '2025-03-01' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.fields).toHaveProperty('employeeCode');

    const detail = await hr.get(`/api/employees/${id}`);
    expect(detail.body.employeeCode).toBe('H100');
    expect(detail.body.sensitive.emergencyContacts).toHaveLength(1);

    const upd = await hr.patch(`/api/employees/${id}`, { version: detail.body.version, departmentId: t.deptB, status: 'ACTIVE' });
    expect(upd.status).toBe(200);
    expect(upd.body.version).toBe(detail.body.version + 1);

    const stale = await hr.patch(`/api/employees/${id}`, { version: detail.body.version, firstName: 'Stale' });
    expect(stale.status).toBe(409);

    const timeline = await hr.get(`/api/employees/${id}/timeline`);
    const types = timeline.body.map((e: any) => e.eventType);
    expect(types).toEqual(expect.arrayContaining(['JOINED', 'TRANSFER', 'STATUS_CHANGE']));
    expect(timeline.body.find((e: any) => e.eventType === 'TRANSFER').summary).toBe('Department changed from Engineering to Sales');

    const audit = await hr.get(`/api/audit-logs?entityType=employee&entityId=${id}`);
    const updated = audit.body.items.find((a: any) => a.action === 'employee.updated');
    expect(updated.changedFields).toEqual(expect.arrayContaining(['departmentId', 'status']));
    // Audit log never stores personal values.
    const raw = await ctx.db.selectFrom('audit_logs').select(sql<string>`metadata::text`.as('m')).where('entity_id', '=', id).execute();
    expect(JSON.stringify(raw)).not.toContain('98765');
  });

  it('validates input and business rules', async () => {
    const hr = await as('HR_ADMIN');
    const bad = await hr.post('/api/employees', {
      employeeCode: 'bad code!', firstName: '', workEmail: 'not-an-email', employmentType: 'FULL_TIME', status: 'EXITED',
      dateOfJoining: '2025-03-01', exitDate: '2025-01-01',
    });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.fields)).toEqual(expect.arrayContaining(['employeeCode', 'firstName', 'workEmail', 'exitDate']));

    const r = await hr.get(`/api/employees/${t.employees.sales}`);
    const exited = await hr.patch(`/api/employees/${t.employees.sales}`, { version: r.body.version, status: 'EXITED' });
    expect(exited.status).toBe(400);
    expect(exited.body.error.fields).toHaveProperty('exitDate');
  });

  it('prevents circular reporting lines', async () => {
    const hr = await as('HR_ADMIN');
    const m = await hr.get(`/api/employees/${t.employees.manager}`);
    const r = await hr.patch(`/api/employees/${t.employees.manager}`, { version: m.body.version, managerId: t.employees.dev });
    expect(r.status).toBe(400);
    expect(r.body.error.fields.managerId).toMatch(/circular/);
  });

  it('search treats wildcard characters literally', async () => {
    const hr = await as('HR_ADMIN');
    const r = await hr.get('/api/employees?search=%25%25');
    expect(r.body.total).toBe(0);
  });

  it('partial org updates do not reset unspecified fields', async () => {
    const hr = await as('HR_ADMIN');
    const created = await hr.post('/api/branches', { name: 'Pune', code: 'PNQ', isActive: false, countryCode: 'IN' });
    await hr.patch(`/api/branches/${created.body.id}`, { name: 'Pune Office' });
    const b = (await hr.get('/api/branches')).body.find((x: any) => x.id === created.body.id);
    expect(b).toMatchObject({ name: 'Pune Office', isActive: false });
  });
});

describe('audit log integrity', () => {
  it('is append-only at the database level', async () => {
    await expect(sql`UPDATE audit_logs SET action = 'tampered'`.execute(ctx.db)).rejects.toThrow(/append-only/);
    await expect(sql`DELETE FROM audit_logs`.execute(ctx.db)).rejects.toThrow(/append-only/);
  });
});
