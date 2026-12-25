import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { addDays, localParts, weekday } from '../src/lib/calendar.js';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;
let hr: Client, hrExec: Client, emp: Client, lead: Client, mgr: Client;
let typeId: string;
const today = localParts('Asia/Kolkata').date;
const year = Number(today.slice(0, 4)) + 1;
let monday = `${year}-03-01`;
while (weekday(monday) !== 1) monday = addDays(monday, 1);
const day = (n: number) => addDays(monday, n);

const ledgerSum = async (requestId: string) => Number((await ctx.db.selectFrom('leave_ledger').select(sql<string>`coalesce(sum(amount),0)`.as('s'))
  .where('request_id', '=', requestId).executeTakeFirstOrThrow()).s);
const mine = async (id: string) => (await emp.get('/api/leave/requests?view=mine')).body.items.find((r: any) => r.id === id);

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'lap');
  hr = await login(ctx.app, t.users.HR_ADMIN!.email);
  hrExec = await login(ctx.app, t.users.HR_EXECUTIVE!.email);
  emp = await login(ctx.app, t.users.EMPLOYEE!.email); // dev → manager is lead → lead's manager is manager
  lead = await login(ctx.app, t.users.TEAM_LEADER!.email);
  mgr = await login(ctx.app, t.users.DEPARTMENT_MANAGER!.email);
});
afterAll(async () => ctx.close());

describe('multi-level leave approval', () => {
  it('validates and stores a leave type approval chain', async () => {
    const bad1 = await hr.post('/api/leave/types', { code: 'BAD', name: 'Bad', annualEntitlement: 5, approvalSteps: [{ kind: 'HR', minDays: 2 }] });
    expect(bad1.status).toBe(400);
    const bad2 = await hr.post('/api/leave/types', { code: 'BAD', name: 'Bad', annualEntitlement: 5, approvalSteps: [{ kind: 'MANAGER' }, { kind: 'MANAGER' }] });
    expect(bad2.status).toBe(400);
    const r = await hr.post('/api/leave/types', {
      code: 'EL', name: 'Earned', annualEntitlement: 20,
      approvalSteps: [{ kind: 'MANAGER', minDays: 0 }, { kind: 'SKIP_LEVEL', minDays: 2 }, { kind: 'HR', minDays: 3 }],
    });
    expect(r.status).toBe(201);
    typeId = r.body.id;
    const def = await hr.post('/api/leave/types', { code: 'CL', name: 'Casual', annualEntitlement: 5 });
    expect((await emp.get('/api/leave/types')).body.find((x: any) => x.id === def.body.id).approvalSteps).toEqual([{ kind: 'MANAGER', minDays: 0 }]);
    expect((await hr.post('/api/leave/allocations/run', { year })).status).toBe(200);
  });

  it('short requests need only the steps that apply', async () => {
    const p = await emp.post('/api/leave/preview', { leaveTypeId: typeId, startDate: day(0), endDate: day(0) });
    expect(p.body.approvers).toEqual(['Reporting manager']);
    const r = await emp.post('/api/leave/requests', { leaveTypeId: typeId, startDate: day(0), endDate: day(0) });
    expect(r.body.approvalSteps).toBe(1);
    const a = await lead.post(`/api/leave/requests/${r.body.id}/approve`, {});
    expect(a.body).toMatchObject({ final: true, status: 'APPROVED' });
    expect(await ledgerSum(r.body.id)).toBe(-1);
  });

  it('walks manager → skip-level → HR, one person per step, ledger on final approval only', async () => {
    const p = await emp.post('/api/leave/preview', { leaveTypeId: typeId, startDate: day(7), endDate: day(9) });
    expect(p.body.approvers).toEqual(['Reporting manager', "Manager's manager", 'HR']);
    const r = await emp.post('/api/leave/requests', { leaveTypeId: typeId, startDate: day(7), endDate: day(9), reason: 'Family trip' });
    expect(r.body.approvalSteps).toBe(3);
    const id = r.body.id;

    // Step 0: the skip-level manager is not asked yet (department managers can still act on manager steps in their scope).
    expect((await emp.post(`/api/leave/requests/${id}/approve`, {})).status).toBe(403);
    const leadQueue = (await lead.get('/api/leave/requests?view=approvals')).body.items.map((x: any) => x.id);
    expect(leadQueue).toContain(id);
    const s0 = await lead.post(`/api/leave/requests/${id}/approve`, { note: 'Fine by me' });
    expect(s0.body).toMatchObject({ final: false, status: 'PENDING' });
    expect(await ledgerSum(id)).toBe(0);

    // The same person cannot approve the next step.
    expect((await lead.post(`/api/leave/requests/${id}/approve`, {})).status).toBe(403);
    expect((await lead.get('/api/leave/requests?view=approvals')).body.items.map((x: any) => x.id)).not.toContain(id);

    // Step 1: skip-level manager sees and approves it.
    const mq = (await mgr.get('/api/leave/requests?view=approvals')).body.items.find((x: any) => x.id === id);
    expect(mq).toMatchObject({ canDecide: true });
    expect((await mgr.get('/api/dashboard/summary')).body.pendingApprovals.leave).toBeGreaterThanOrEqual(1);
    expect((await mgr.post(`/api/leave/requests/${id}/approve`, {})).body.final).toBe(false);

    const mid = await mine(id);
    expect(mid.status).toBe('PENDING');
    expect(mid.approvals.map((s: any) => s.state)).toEqual(['APPROVED', 'APPROVED', 'WAITING']);
    expect(mid.approvals[0]).toMatchObject({ kind: 'MANAGER', note: 'Fine by me' });
    expect(mid.approvals[1].approverName).toMatch(/Manager/);

    // Step 2: HR (leave.manage) finishes it.
    expect((await mgr.post(`/api/leave/requests/${id}/approve`, {})).status).toBe(403);
    const fin = await hr.post(`/api/leave/requests/${id}/approve`, {});
    expect(fin.body).toMatchObject({ final: true, status: 'APPROVED' });
    expect(await ledgerSum(id)).toBe(-3);
    expect((await hr.post(`/api/leave/requests/${id}/approve`, {})).status).toBe(409);
    const done = await mine(id);
    expect(done.approvals.map((s: any) => s.state)).toEqual(['APPROVED', 'APPROVED', 'APPROVED']);

    const steps = await ctx.db.selectFrom('leave_approvals').select(['step', 'kind', 'decision']).where('request_id', '=', id).orderBy('step').execute();
    expect(steps.map((s) => s.kind)).toEqual(['MANAGER', 'SKIP_LEVEL', 'HR']);
    await expect(sql`UPDATE leave_approvals SET decision = 'REJECTED', note = 'x' WHERE request_id = ${id}`.execute(ctx.db)).rejects.toThrow(/cannot be changed/);
    await expect(sql`DELETE FROM leave_approvals WHERE request_id = ${id}`.execute(ctx.db)).rejects.toThrow(/cannot be changed/);
  });

  it('a rejection at any step ends the request without touching the ledger', async () => {
    const r = await emp.post('/api/leave/requests', { leaveTypeId: typeId, startDate: day(14), endDate: day(16) });
    const id = r.body.id;
    await lead.post(`/api/leave/requests/${id}/approve`, {});
    expect((await mgr.post(`/api/leave/requests/${id}/reject`, {})).status).toBe(400);
    const rej = await mgr.post(`/api/leave/requests/${id}/reject`, { note: 'Release week' });
    expect(rej.body).toMatchObject({ final: true, status: 'REJECTED' });
    expect(await ledgerSum(id)).toBe(0);
    const v = await mine(id);
    expect(v.approvals.map((s: any) => s.state)).toEqual(['APPROVED', 'REJECTED', 'SKIPPED']);
    expect(v.decisionNote).toBe('Release week');
  });

  it('routes to HR when there is no manager, and HR steps need different HR people', async () => {
    // sales has no manager: MANAGER step falls back to HR, and the HR step is not repeated.
    const r = await hr.post('/api/leave/requests', { employeeId: t.employees.sales, leaveTypeId: typeId, startDate: day(21), endDate: day(23) });
    expect(r.status).toBe(201);
    expect(r.body.approvalSteps).toBe(1);
    expect((await lead.post(`/api/leave/requests/${r.body.id}/approve`, {})).status).toBe(404);
    const item = (await hrExec.get('/api/leave/requests?view=approvals')).body.items.find((x: any) => x.id === r.body.id);
    expect(item.approvals[0]).toMatchObject({ kind: 'HR', fallback: true, state: 'WAITING' });
    expect((await hrExec.post(`/api/leave/requests/${r.body.id}/approve`, {})).body.final).toBe(true);

    // An HR person who approved the manager step cannot also approve the HR step.
    const r2 = await emp.post('/api/leave/requests', { leaveTypeId: typeId, startDate: day(28), endDate: day(30) });
    await hr.post(`/api/leave/requests/${r2.body.id}/approve`, {}); // manager step, HR override
    await mgr.post(`/api/leave/requests/${r2.body.id}/approve`, {});
    expect((await hr.post(`/api/leave/requests/${r2.body.id}/approve`, {})).status).toBe(403);
    expect((await hrExec.post(`/api/leave/requests/${r2.body.id}/approve`, {})).body.final).toBe(true);
  });
});
