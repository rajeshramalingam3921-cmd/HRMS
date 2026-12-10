import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let A: Tenant;
let B: Tenant;
let adminA: Client;

beforeAll(async () => {
  ctx = await setupApp();
  A = await createTenant(ctx.db, 'tenA');
  B = await createTenant(ctx.db, 'tenB');
  adminA = await login(ctx.app, A.users.COMPANY_ADMIN!.email);
});
afterAll(async () => ctx.close());

describe('tenant isolation', () => {
  it('lists only the active company employees', async () => {
    const r = await adminA.get('/api/employees?pageSize=100');
    expect(r.status).toBe(200);
    const ids = r.body.items.map((e: any) => e.id);
    expect(ids).toContain(A.employees.dev);
    for (const id of Object.values(B.employees)) expect(ids).not.toContain(id);
  });

  it('returns 404 (not 403) for another tenant record — no existence leak', async () => {
    expect((await adminA.get(`/api/employees/${B.employees.dev}`)).status).toBe(404);
    expect((await adminA.get(`/api/employees/${B.employees.dev}/timeline`)).status).toBe(404);
    expect((await adminA.patch(`/api/employees/${B.employees.dev}`, { version: 1, firstName: 'Hacked' })).status).toBe(404);
    expect((await adminA.patch(`/api/departments/${B.deptA}`, { name: 'Hacked' })).status).toBe(404);
    expect((await adminA.patch(`/api/branches/${B.branch}`, { name: 'Hacked' })).status).toBe(404);
    const still = await ctx.db.selectFrom('employees').select('first_name').where('id', '=', B.employees.dev).executeTakeFirstOrThrow();
    expect(still.first_name).toBe('Dev');
  });

  it('rejects cross-tenant references when creating or updating employees', async () => {
    const r = await adminA.post('/api/employees', {
      employeeCode: 'X100', firstName: 'Cross', employmentType: 'FULL_TIME', status: 'ACTIVE', dateOfJoining: '2025-01-01',
      departmentId: B.deptA, managerId: B.employees.manager,
    });
    expect(r.status).toBe(400);
    expect(r.body.error.fields).toHaveProperty('departmentId');
    expect(r.body.error.fields).toHaveProperty('managerId');
  });

  it('database composite foreign keys also block cross-tenant references', async () => {
    await expect(ctx.db.updateTable('employees').set({ department_id: B.deptA }).where('id', '=', A.employees.dev).execute())
      .rejects.toThrow(/foreign key/);
  });

  it('cannot switch into a company without membership', async () => {
    expect((await adminA.post('/api/auth/switch-company', { companyId: B.companyId })).status).toBe(403);
  });

  it('org lists, dashboard, search and audit are tenant-scoped', async () => {
    const depts = await adminA.get('/api/departments');
    expect(depts.body.map((d: any) => d.id)).not.toContain(B.deptA);
    const dash = await adminA.get('/api/dashboard/summary');
    expect(dash.body.headcount.total).toBe(4);
    const search = await adminA.get(`/api/search?q=${encodeURIComponent('Dev')}`);
    expect(search.body.employees.every((e: any) => Object.values(A.employees).includes(e.id))).toBe(true);
    const adminB = await login(ctx.app, B.users.COMPANY_ADMIN!.email);
    await adminB.post('/api/branches', { name: 'B only', code: 'BONLY' });
    const audit = await adminA.get('/api/audit-logs?pageSize=100');
    expect(audit.body.items.some((a: any) => a.action === 'branch.created')).toBe(false);
  });

  it('super admin can switch into any company', async () => {
    const { hashPassword } = await import('../src/auth/password.js');
    const { PASSWORD } = await import('./helpers.js');
    await ctx.db.insertInto('users').values({ email: 'root@test.local', full_name: 'Root', password_hash: await hashPassword(PASSWORD), is_super_admin: true }).execute();
    const root = await login(ctx.app, 'root@test.local');
    const sw = await root.post('/api/auth/switch-company', { companyId: B.companyId });
    expect(sw.status).toBe(200);
    expect(sw.body.activeCompany.companyId).toBe(B.companyId);
    const list = await root.get('/api/employees?pageSize=100');
    expect(list.body.items.map((e: any) => e.id)).toContain(B.employees.dev);
  });
});
