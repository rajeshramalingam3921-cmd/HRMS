import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { mulDiv } from '../src/lib/payroll.js';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;
let other: Tenant;
let admin: Client;
let payroll: Client;
let emp: Client;
let hrExec: Client;
const comp: Record<string, string> = {};
let elType: string;
let sid: string;

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'fnf');
  other = await createTenant(ctx.db, 'fnfB');
  admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
  payroll = await login(ctx.app, t.users.PAYROLL_MANAGER!.email);
  emp = await login(ctx.app, t.users.EMPLOYEE!.email);
  hrExec = await login(ctx.app, t.users.HR_EXECUTIVE!.email);
  for (const code of ['BASIC', 'HRA']) comp[code] = (await payroll.post('/api/salary-components', { code, name: code === 'BASIC' ? 'Basic' : 'House rent', kind: 'EARNING' })).body.id;
  for (const e of [t.employees.dev, t.employees.lead]) {
    await payroll.post(`/api/employees/${e}/compensation`, { effectiveFrom: '2024-01-15', annualCtc: '504000', reason: 'Joining',
      lines: [{ componentId: comp.BASIC, monthly: '30000' }, { componentId: comp.HRA, monthly: '12000' }] });
  }
  const types = await ctx.db.insertInto('leave_types').values([
    { company_id: t.companyId, code: 'EL', name: 'Earned leave', is_paid: true, annual_entitlement: 15, accrual: 'NONE', carry_forward_max: 0 },
    { company_id: t.companyId, code: 'LWP', name: 'Unpaid', is_paid: false, annual_entitlement: 0, accrual: 'NONE', carry_forward_max: 0, allow_negative: true },
  ]).returning(['id', 'code']).execute();
  elType = types.find((x) => x.code === 'EL')!.id;
  await ctx.db.insertInto('leave_ledger').values({ company_id: t.companyId, employee_id: t.employees.dev, leave_type_id: elType, year: 2025, kind: 'GRANT', amount: '10.5' }).execute();
  await ctx.db.insertInto('leave_requests').values({ company_id: t.companyId, employee_id: t.employees.dev, leave_type_id: types.find((x) => x.code === 'LWP')!.id,
    start_date: '2025-03-12', end_date: '2025-03-12', days: 1, status: 'APPROVED' }).execute();
});
afterAll(async () => ctx.close());

const encashment = () => ({ leaveTypeIds: [elType], basisComponentIds: [comp.BASIC], divisor: 30 });

describe('full-and-final settlement', () => {
  it('needs a recorded exit and payroll rights', async () => {
    expect((await payroll.post('/api/settlements', { employeeId: t.employees.dev })).status).toBe(400);
    await ctx.db.updateTable('employees').set({ exit_date: '2025-03-20', status: 'NOTICE_PERIOD' }).where('id', '=', t.employees.dev).execute();
    expect((await hrExec.post('/api/settlements', { employeeId: t.employees.dev })).status).toBe(403);
    expect((await payroll.post('/api/settlements', { employeeId: other.employees.dev })).status).toBe(404);
    expect((await payroll.post('/api/settlements', { employeeId: t.employees.dev, encashment: { ...encashment(), divisor: 0 } })).status).toBe(400);
    expect((await payroll.get('/api/settlements/candidates')).body.map((c: any) => c.id)).toEqual([t.employees.dev]);
  });

  it('computes exit-month salary and leave encashment with their inputs', async () => {
    const r = await payroll.post('/api/settlements', { employeeId: t.employees.dev, encashment: encashment() });
    expect(r.status).toBe(201);
    sid = r.body.id;
    expect((await payroll.post('/api/settlements', { employeeId: t.employees.dev })).status).toBe(409);
    const d = (await payroll.get(`/api/settlements/${sid}`)).body;
    const amt = (code: string) => d.lines.find((l: any) => l.code === code)?.amount;
    // 20 days employed in March (31 days), 1 day unpaid leave → 19 payable days.
    expect(amt('BASIC')).toBe(mulDiv(3_000_000, 19, 31));
    expect(amt('HRA')).toBe(mulDiv(1_200_000, 19, 31));
    expect(d.lines.find((l: any) => l.code === 'BASIC').basis).toMatchObject({ payableDays: 19, lopDays: 1, from: '2025-03-01', to: '2025-03-20' });
    // 10.5 days × ₹30,000 ÷ 30.
    expect(amt('ENC_EL')).toBe(1_050_000);
    expect(d.lines.find((l: any) => l.code === 'ENC_EL').basis).toMatchObject({ balanceDays: 10.5, divisor: 30, components: ['BASIC'] });
    expect(d.earnings).toBe(amt('BASIC') + amt('HRA') + 1_050_000);
    expect(d.warnings.join(' ')).toMatch(/Gratuity.*not computed/);
    expect(d.canEdit).toBe(true);
  });

  it('takes manual lines and never repeats salary that a payroll run already covers', async () => {
    expect((await payroll.post(`/api/settlements/${sid}/lines`, { kind: 'EARNING', code: 'GRATUITY', label: 'Gratuity', amount: '0' })).status).toBe(400);
    expect((await payroll.post(`/api/settlements/${sid}/lines`, { kind: 'EARNING', code: 'gratuity', label: 'Gratuity (checked by payroll)', amount: '50000' })).status).toBe(201);
    const rec = await payroll.post(`/api/settlements/${sid}/lines`, { kind: 'DEDUCTION', code: 'NOTICE', label: 'Notice shortfall recovery', amount: '10000' });
    expect(rec.status).toBe(201);
    const run = await payroll.post('/api/payroll/runs', { period: '2025-03' });
    expect((await payroll.post(`/api/payroll/runs/${run.body.id}/calculate`)).status).toBe(200);
    expect((await payroll.put(`/api/settlements/${sid}/inputs`, { encashment: encashment() })).status).toBe(200);
    let d = (await payroll.get(`/api/settlements/${sid}`)).body;
    expect(d.lines.map((l: any) => l.code)).toEqual(['ENC_EL', 'GRATUITY', 'NOTICE']);
    expect(d.warnings.join(' ')).toMatch(/calculated payroll run/);
    expect(d.net).toBe(1_050_000 + 5_000_000 - 1_000_000);

    expect((await payroll.post(`/api/payroll/runs/${run.body.id}/cancel`)).status).toBe(200);
    expect((await payroll.put(`/api/settlements/${sid}/inputs`, { encashment: null })).status).toBe(200);
    d = (await payroll.get(`/api/settlements/${sid}`)).body;
    expect(d.lines.map((l: any) => l.code)).toEqual(['BASIC', 'HRA', 'GRATUITY', 'NOTICE']);
    expect((await payroll.post(`/api/settlements/${sid}/lines/${d.lines[0].id}`, {})).status).toBe(404); // no such route
    const del = await ctx.app.inject({ method: 'DELETE', url: `/api/settlements/${sid}/lines/${d.lines[0].id}`, headers: { cookie: payroll.cookie, 'x-csrf-token': payroll.csrf } });
    expect(del.statusCode).toBe(404); // computed lines change only by recalculating
    expect((await payroll.put(`/api/settlements/${sid}/inputs`, { encashment: encashment() })).status).toBe(200);
  });

  it('is approved by someone other than the submitter, then frozen', async () => {
    expect((await emp.get(`/api/settlements/${sid}`)).status).toBe(403);
    expect((await payroll.post(`/api/settlements/${sid}/approve`)).status).toBe(403); // lacks payroll.approve
    expect((await payroll.post(`/api/settlements/${sid}/submit`)).status).toBe(200);
    expect((await payroll.post(`/api/settlements/${sid}/lines`, { kind: 'EARNING', code: 'BONUS', label: 'Bonus', amount: '1' })).status).toBe(409);
    expect((await admin.post(`/api/settlements/${sid}/return`, {})).status).toBe(400);
    expect((await admin.post(`/api/settlements/${sid}/return`, { note: 'Attach the gratuity working' })).status).toBe(200);
    expect((await payroll.get(`/api/settlements/${sid}`)).body).toMatchObject({ status: 'DRAFT', returnNote: 'Attach the gratuity working' });
    expect((await payroll.post(`/api/settlements/${sid}/submit`)).status).toBe(200);
    expect((await emp.get('/api/settlements/mine')).body).toBeNull(); // not visible until approved
    expect((await admin.post(`/api/settlements/${sid}/approve`)).status).toBe(200);
    expect((await admin.post(`/api/settlements/${sid}/approve`)).status).toBe(409);

    await expect(sql`UPDATE final_settlement_lines SET amount_paise = 1 WHERE settlement_id = ${sid}`.execute(ctx.db)).rejects.toThrow(/cannot be changed/);
    await expect(sql`UPDATE final_settlements SET net_paise = 1 WHERE id = ${sid}`.execute(ctx.db)).rejects.toThrow(/only be marked paid/);
    await expect(sql`DELETE FROM final_settlements WHERE id = ${sid}`.execute(ctx.db)).rejects.toThrow(/never deleted/);
    expect((await payroll.post(`/api/settlements/${sid}/cancel`, { reason: 'x' })).status).toBe(409);

    const mine = await emp.get('/api/settlements/mine');
    expect(mine.body).toMatchObject({ id: sid, status: 'APPROVED', canEdit: false });
    expect((await payroll.post(`/api/settlements/${sid}/paid`, {})).status).toBe(400);
    expect((await payroll.post(`/api/settlements/${sid}/paid`, { paymentReference: 'UTR-TEST-001' })).status).toBe(200);
    await expect(sql`UPDATE final_settlements SET notes = 'x' WHERE id = ${sid}`.execute(ctx.db)).rejects.toThrow(/paid and cannot be changed/);
  });

  it('stops anyone approving what they submitted, and can be cancelled before approval', async () => {
    await ctx.db.updateTable('employees').set({ exit_date: '2025-04-10' }).where('id', '=', t.employees.lead).execute();
    const s = await admin.post('/api/settlements', { employeeId: t.employees.lead });
    expect(s.status).toBe(201);
    expect((await admin.post(`/api/settlements/${s.body.id}/submit`)).status).toBe(200);
    expect((await admin.post(`/api/settlements/${s.body.id}/approve`)).status).toBe(403);
    expect((await payroll.post(`/api/settlements/${s.body.id}/cancel`, {})).status).toBe(400);
    expect((await payroll.post(`/api/settlements/${s.body.id}/cancel`, { reason: 'Exit withdrawn' })).status).toBe(200);
    expect((await admin.post('/api/settlements', { employeeId: t.employees.lead })).status).toBe(201); // a new one is allowed after cancelling
    expect((await payroll.get('/api/settlements')).body).toHaveLength(3);
    const otherPay = await login(ctx.app, other.users.PAYROLL_MANAGER!.email);
    expect((await otherPay.get(`/api/settlements/${sid}`)).status).toBe(404);
  });
});
