import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { addDays, localParts, weekday, zonedToUtc } from '../src/lib/calendar.js';
import { buildDays, computeMetrics } from '../src/lib/attendance.js';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;
let other: Tenant;
let hr: Client;
let emp: Client;
let lead: Client;
let annualId: string;
let unpaidId: string;
const today = localParts('Asia/Kolkata').date;
// A Monday in early February of next year, so a multi-week range never crosses a year boundary.
let monday = `${Number(today.slice(0, 4)) + 1}-02-01`;
while (weekday(monday) !== 1) monday = addDays(monday, 1);
const year = Number(monday.slice(0, 4));
// A past weekday after the test employees joined (2024-01-15).
let pastWeekday = addDays(today, -7);
while ([0, 6].includes(weekday(pastWeekday))) pastWeekday = addDays(pastWeekday, -1);

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'lv');
  other = await createTenant(ctx.db, 'lvB');
  hr = await login(ctx.app, t.users.HR_ADMIN!.email);
  emp = await login(ctx.app, t.users.EMPLOYEE!.email);
  lead = await login(ctx.app, t.users.TEAM_LEADER!.email);
});
afterAll(async () => ctx.close());

describe('leave configuration and allocation', () => {
  it('only leave managers configure leave types', async () => {
    expect((await emp.post('/api/leave/types', { code: 'X', name: 'X', annualEntitlement: 1 })).status).toBe(403);
    const a = await hr.post('/api/leave/types', { code: 'el', name: 'Earned Leave', annualEntitlement: 12, carryForwardMax: 5 });
    expect(a.status).toBe(201);
    annualId = a.body.id;
    const u = await hr.post('/api/leave/types', { code: 'LWP', name: 'Leave without pay', isPaid: false, annualEntitlement: 0, accrual: 'NONE', allowNegative: true });
    unpaidId = u.body.id;
    await hr.post('/api/leave/types', { code: 'SL', name: 'Sick Leave', annualEntitlement: 6, accrual: 'MONTHLY' });
    const types = (await emp.get('/api/leave/types')).body;
    expect(types.find((x: any) => x.code === 'EL')).toMatchObject({ annualEntitlement: 12, carryForwardMax: 5, isPaid: true });
  });

  it('carries forward up to the cap, lapses the rest, and is idempotent', async () => {
    await hr.post('/api/leave/adjustments', { employeeId: t.employees.dev, leaveTypeId: annualId, year: year - 1, amount: 8, note: 'Opening balance' });
    const run = await hr.post('/api/leave/allocations/run', { year });
    expect(run.status).toBe(200);
    expect(run.body.entriesCreated).toBeGreaterThan(0);
    const again = await hr.post('/api/leave/allocations/run', { year });
    expect(again.body.entriesCreated).toBe(0);
    const bal = (await emp.get(`/api/leave/balances?year=${year}`)).body.find((b: any) => b.code === 'EL');
    expect(bal.credited).toBe(17); // 12 granted + 5 carried (cap), 3 lapsed in previous year
    const prev = (await emp.get(`/api/leave/balances?year=${year - 1}`)).body.find((b: any) => b.code === 'EL');
    expect(prev.available).toBe(0);
  });

  it('the leave ledger is append-only', async () => {
    await expect(sql`UPDATE leave_ledger SET amount = 100`.execute(ctx.db)).rejects.toThrow(/append-only/);
    await expect(sql`DELETE FROM leave_ledger`.execute(ctx.db)).rejects.toThrow(/append-only/);
  });
});

describe('leave requests', () => {
  let requestId: string;

  it('excludes weekly offs and holidays from the day count', async () => {
    await hr.post('/api/holidays', { date: addDays(monday, 2), name: 'Test Holiday' });
    const p = await emp.post('/api/leave/preview', { leaveTypeId: annualId, startDate: monday, endDate: addDays(monday, 6) });
    expect(p.status).toBe(200);
    expect(p.body.days).toBe(4); // Mon–Sun minus Wed holiday, Sat, Sun
    expect(p.body.excludedDates.map((d: any) => d.reason)).toEqual(expect.arrayContaining(['Test Holiday', 'Weekly off']));
  });

  it('applies, blocks overlaps and over-balance requests', async () => {
    const r = await emp.post('/api/leave/requests', { leaveTypeId: annualId, startDate: monday, endDate: addDays(monday, 4), reason: 'Family trip' });
    expect(r.status).toBe(201);
    expect(r.body.days).toBe(4);
    requestId = r.body.id;
    const overlap = await emp.post('/api/leave/requests', { leaveTypeId: annualId, startDate: addDays(monday, 1), endDate: addDays(monday, 1), halfDay: 'FIRST_HALF' });
    expect(overlap.status).toBe(409);
    const tooMuch = await emp.post('/api/leave/requests', { leaveTypeId: annualId, startDate: addDays(monday, 7), endDate: addDays(monday, 39) });
    expect(tooMuch.status).toBe(400);
    // Pending days reduce availability.
    const bal = (await emp.get(`/api/leave/balances?year=${year}`)).body.find((b: any) => b.code === 'EL');
    expect(bal).toMatchObject({ pending: 4, available: 13 });
  });

  it('routes approval to the manager and enforces scope', async () => {
    // The team leader's notification arrived.
    expect((await lead.get('/api/notifications')).body.items.some((n: any) => n.type === 'leave.requested')).toBe(true);
    // Employee cannot approve own request.
    expect((await emp.post(`/api/leave/requests/${requestId}/approve`, {})).status).toBe(403);
    // Another company's HR cannot see it.
    const hrB = await login(ctx.app, other.users.HR_ADMIN!.email);
    expect((await hrB.post(`/api/leave/requests/${requestId}/approve`, {})).status).toBe(404);
    // Reject needs a reason.
    expect((await lead.post(`/api/leave/requests/${requestId}/reject`, {})).status).toBe(400);
    const q = await lead.get('/api/leave/requests?view=approvals');
    expect(q.body.items.map((i: any) => i.id)).toContain(requestId);
    expect(q.body.items.find((i: any) => i.id === requestId).canDecide).toBe(true);
    expect((await lead.post(`/api/leave/requests/${requestId}/approve`, { note: 'Enjoy' })).status).toBe(200);
    expect((await lead.post(`/api/leave/requests/${requestId}/approve`, {})).status).toBe(409);
    const bal = (await emp.get(`/api/leave/balances?year=${year}`)).body.find((b: any) => b.code === 'EL');
    expect(bal).toMatchObject({ used: 4, pending: 0, available: 13 });
    expect((await emp.get('/api/notifications')).body.items[0].title).toMatch(/approved/);
  });

  it('a team leader cannot act on employees outside their team', async () => {
    const sales = await hr.post('/api/leave/requests', { employeeId: t.employees.sales, leaveTypeId: unpaidId, startDate: monday, endDate: monday });
    expect(sales.status).toBe(201);
    expect((await lead.post(`/api/leave/requests/${sales.body.id}/approve`, {})).status).toBe(404);
    expect((await lead.get('/api/leave/requests?view=approvals')).body.items.map((i: any) => i.id)).not.toContain(sales.body.id);
    expect((await emp.post('/api/leave/requests', { employeeId: t.employees.sales, leaveTypeId: unpaidId, startDate: monday, endDate: monday })).status).toBe(403);
  });

  it('cancelling approved future leave credits the balance back', async () => {
    expect((await emp.post(`/api/leave/requests/${requestId}/cancel`, {})).status).toBe(200);
    const bal = (await emp.get(`/api/leave/balances?year=${year}`)).body.find((b: any) => b.code === 'EL');
    expect(bal).toMatchObject({ used: 0, available: 17 });
    const ledger = (await emp.get(`/api/leave/ledger?year=${year}`)).body.map((l: any) => l.kind);
    expect(ledger).toEqual(expect.arrayContaining(['APPLICATION', 'CANCELLATION', 'GRANT', 'CARRY_FORWARD']));
  });
});

describe('attendance', () => {
  it('computes late, early, overtime and status from shift rules', () => {
    const tz = 'Asia/Kolkata';
    const rule = { startTime: '09:00', endTime: '18:00', graceMinutes: 10, halfDayMinutes: 240, fullDayMinutes: 480 };
    const m = computeMetrics(tz, rule, zonedToUtc(tz, '2026-03-02', '09:25'), zonedToUtc(tz, '2026-03-02', '17:30'));
    expect(m).toMatchObject({ late: 25, early: 30, worked: 485, status: 'PRESENT', overtime: 5 });
    expect(computeMetrics(tz, rule, zonedToUtc(tz, '2026-03-02', '09:05'), zonedToUtc(tz, '2026-03-02', '14:00')))
      .toMatchObject({ late: 0, status: 'HALF_DAY' });
  });

  it('checks in and out once per day', async () => {
    const lv = await login(ctx.app, t.users.DEPARTMENT_MANAGER!.email);
    expect((await lv.post('/api/attendance/check-in')).status).toBe(201);
    expect((await lv.post('/api/attendance/check-in')).status).toBe(409);
    const todayRes = await lv.get('/api/attendance/today');
    expect(todayRes.body.record.status).toBe('IN_PROGRESS');
    expect((await lv.post('/api/attendance/check-out')).status).toBe(200);
    expect((await lv.post('/api/attendance/check-out')).status).toBe(409);
  });

  it('corrections need manager approval and keep the previous values in the audit log', async () => {
    const before = (await emp.get(`/api/attendance/days?from=${pastWeekday}&to=${pastWeekday}`)).body[0];
    expect(before.status).toBe('ABSENT');
    const r = await emp.post('/api/attendance/regularizations', { date: pastWeekday, checkIn: '09:00', checkOut: '18:00', reason: 'Forgot to check in' });
    expect(r.status).toBe(201);
    expect((await emp.post('/api/attendance/regularizations', { date: pastWeekday, checkIn: '09:00', checkOut: '18:00', reason: 'dup' })).status).toBe(409);
    expect((await emp.post(`/api/attendance/regularizations/${r.body.id}/approve`, {})).status).toBe(403);
    expect((await lead.post(`/api/attendance/regularizations/${r.body.id}/approve`, {})).status).toBe(200);
    const after = (await emp.get(`/api/attendance/days?from=${pastWeekday}&to=${pastWeekday}`)).body[0];
    expect(after).toMatchObject({ status: 'PRESENT', workedMinutes: 540 });
    const audit = await ctx.db.selectFrom('audit_logs').select('metadata').where('entity_id', '=', r.body.id).where('action', '=', 'attendance.regularization_approved').executeTakeFirstOrThrow();
    expect(audit.metadata).toHaveProperty('previous');
  });

  it('employees cannot read others; managers read only their scope', async () => {
    expect((await emp.get(`/api/attendance/days?from=${pastWeekday}&to=${pastWeekday}&employeeId=${t.employees.lead}`)).status).toBe(403);
    expect((await lead.get(`/api/attendance/days?from=${pastWeekday}&to=${pastWeekday}&employeeId=${t.employees.sales}`)).status).toBe(404);
    const s = await lead.get(`/api/attendance/summary?from=${pastWeekday}&to=${pastWeekday}`);
    expect(s.body.map((r: any) => r.employee.id).sort()).toEqual([t.employees.dev, t.employees.lead].sort());
  });

  it('marks unpaid leave and unexplained absence as loss of pay', async () => {
    let d = addDays(pastWeekday, -7);
    while ([0, 6].includes(weekday(d))) d = addDays(d, -1);
    await ctx.db.insertInto('leave_requests').values({
      company_id: t.companyId, employee_id: t.employees.sales, leave_type_id: unpaidId, start_date: d, end_date: d, days: 1, status: 'APPROVED',
    }).execute();
    const days = await buildDays(ctx.db, t.companyId, t.employees.sales, d, pastWeekday);
    expect(days.find((x) => x.date === d)).toMatchObject({ status: 'LEAVE', lopFraction: 1 });
    expect(days.find((x) => x.date === pastWeekday)).toMatchObject({ status: 'ABSENT', lopFraction: 1 });
    expect(days.filter((x) => x.status === 'WEEKLY_OFF').every((x) => x.lopFraction === 0)).toBe(true);
  });

  it('dashboard shows today’s attendance and pending approvals in scope', async () => {
    await emp.post('/api/leave/requests', { leaveTypeId: annualId, startDate: addDays(monday, 7), endDate: addDays(monday, 7) });
    const d = (await lead.get('/api/dashboard/summary')).body;
    expect(d.pendingApprovals.leave).toBe(1);
    expect(d.today).not.toBeNull();
    expect(d.unavailableModules).not.toContain('leave');
  });
});
