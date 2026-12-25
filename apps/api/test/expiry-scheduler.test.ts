import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localParts } from '../src/lib/calendar.js';
import { runExpiryAlerts } from '../src/lib/expiryAlerts.js';
import { runDueJobs } from '../src/lib/scheduler.js';
import { createTenant, setupApp, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant, other: Tenant;
const today = localParts('Asia/Kolkata').date;
const shift = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const addDoc = async (tenant: Tenant, employeeId: string, title: string, expiresOn: string | null, status: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE') => {
  const f = await ctx.db.insertInto('stored_files').values({
    company_id: tenant.companyId, storage_key: randomBytes(24).toString('hex'), original_name: 'x.pdf', content_type: 'application/pdf', size_bytes: 10, sha256: 'a'.repeat(64), uploaded_by: null,
  }).returning('id').executeTakeFirstOrThrow();
  return (await ctx.db.insertInto('employee_documents').values({
    company_id: tenant.companyId, employee_id: employeeId, file_id: f.id, category: 'ID_PROOF', title, expires_on: expiresOn, status,
    ...(status === 'ARCHIVED' ? { archived_at: new Date(), archive_reason: 'Replaced', archived_by: tenant.users.HR_ADMIN!.userId } : {}),
  }).returning('id').executeTakeFirstOrThrow()).id;
};
const addCert = async (tenant: Tenant, employeeId: string, name: string, expiresOn: string, status: 'PENDING' | 'VERIFIED' | 'REJECTED' = 'VERIFIED') =>
  (await ctx.db.insertInto('certifications').values({
    company_id: tenant.companyId, employee_id: employeeId, name, issuer: 'Board', issued_on: shift(-400), expires_on: expiresOn, status, review_note: status === 'REJECTED' ? 'Not legible' : null,
  }).returning('id').executeTakeFirstOrThrow()).id;
const notes = (userId: string) => ctx.db.selectFrom('notifications').select(['type', 'title', 'body', 'link']).where('user_id', '=', userId).orderBy('created_at').execute();

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'exp');
  other = await createTenant(ctx.db, 'expB');
});
afterAll(async () => ctx.close());

describe('document and certification expiry alerts', () => {
  it('announces each stage once, to the employee and as a count-only summary to HR', async () => {
    const me = t.users.EMPLOYEE!;
    await addDoc(t, me.employeeId!, 'Passport', shift(10));
    await addDoc(t, me.employeeId!, 'Work visa', shift(-1));
    await addDoc(t, me.employeeId!, 'Degree', null);
    await addDoc(t, me.employeeId!, 'Licence', shift(200));
    await addDoc(t, me.employeeId!, 'Old passport', shift(3), 'ARCHIVED');
    const cert = await addCert(t, me.employeeId!, 'First aid', shift(5));
    await addCert(t, me.employeeId!, 'Rejected cert', shift(2), 'REJECTED');
    const otherDoc = await addDoc(other, other.users.EMPLOYEE!.employeeId!, 'Other tenant passport', shift(1));

    const first = await runExpiryAlerts(ctx.db, t.companyId, today, 30);
    expect(first).toEqual({ documentsSoon: 1, documentsExpired: 1, certificationsSoon: 1, certificationsExpired: 0 });
    const mine = await notes(me.userId);
    expect(mine.map((n) => n.title).sort()).toEqual(['Certification expiring soon: First aid', 'Document expired: Work visa', 'Document expiring soon: Passport']);
    expect(mine.find((n) => n.title.includes('Passport'))!.link).toBe(`/employees/${me.employeeId}`);
    const hr = (await notes(t.users.HR_ADMIN!.userId)).filter((n) => n.type === 'expiry.summary');
    expect(hr).toHaveLength(1);
    expect(hr[0]!.body).toContain('1 document(s) expiring within 30 days');
    // The summary carries counts only: no document titles or employee names.
    expect(hr[0]!.body).not.toMatch(/Passport|visa|First aid|exp-/i);
    expect((await ctx.db.selectFrom('employee_documents').select('expiry_alert_stage').where('id', '=', otherDoc).executeTakeFirstOrThrow()).expiry_alert_stage).toBeNull();

    // Same day again: nothing new.
    expect(await runExpiryAlerts(ctx.db, t.companyId, today, 30)).toEqual({ documentsSoon: 0, documentsExpired: 0, certificationsSoon: 0, certificationsExpired: 0 });
    expect(await notes(me.userId)).toHaveLength(3);

    // Time passes: the soon-to-expire certification expires and is announced once more.
    expect((await runExpiryAlerts(ctx.db, t.companyId, shift(6), 30)).certificationsExpired).toBe(1);
    // Renewed with a new date inside the window: announced again for the new date.
    await ctx.db.updateTable('certifications').set({ expires_on: shift(20) }).where('id', '=', cert).execute();
    expect((await runExpiryAlerts(ctx.db, t.companyId, shift(6), 30)).certificationsSoon).toBe(1);
    // Exited employees are not alerted.
    await ctx.db.updateTable('employees').set({ status: 'EXITED', exit_date: shift(-1) }).where('id', '=', t.employees.sales).execute();
    await addDoc(t, t.employees.sales, 'Leaver visa', shift(2));
    expect((await runExpiryAlerts(ctx.db, t.companyId, shift(6), 30)).documentsSoon).toBe(0);
  });
});

describe('daily scheduler', () => {
  it('runs each job once per company per local day, after the configured time, and retries failures', async () => {
    const s = await createTenant(ctx.db, 'sched');
    // 00:30 UTC = 06:00 in Asia/Kolkata: before 06:15, nothing runs.
    const early = await runDueJobs(ctx.db, { runAt: '06:15', expiryLeadDays: 30, now: new Date('2031-03-03T00:30:00Z') });
    expect(early.filter((o) => o.companyId === s.companyId)).toEqual([]);
    const late = new Date('2031-03-03T01:00:00Z');
    const ran = (await runDueJobs(ctx.db, { runAt: '06:15', expiryLeadDays: 30, now: late })).filter((o) => o.companyId === s.companyId);
    expect(ran.map((o) => [o.job, o.status])).toEqual([['LEARNING_AUTOMATION', 'SUCCEEDED'], ['EXPIRY_ALERTS', 'SUCCEEDED']]);
    const rows = await ctx.db.selectFrom('scheduled_job_runs').selectAll().where('company_id', '=', s.companyId).execute();
    expect(rows.map((r) => [r.run_date, r.status, r.attempts])).toEqual([['2031-03-03', 'SUCCEEDED', 1], ['2031-03-03', 'SUCCEEDED', 1]]);
    expect((await ctx.db.selectFrom('learning_automation_runs').select('trigger').where('company_id', '=', s.companyId).execute()).map((r) => r.trigger)).toEqual(['SCHEDULED']);

    // Second call the same day (another instance, or cron as well): nothing runs.
    expect((await runDueJobs(ctx.db, { runAt: '06:15', expiryLeadDays: 30, now: late })).filter((o) => o.companyId === s.companyId)).toEqual([]);

    // A failed run is retried, at most three attempts in all.
    const where = ctx.db.updateTable('scheduled_job_runs').where('company_id', '=', s.companyId).where('job', '=', 'EXPIRY_ALERTS');
    await where.set({ status: 'FAILED', attempts: 1 }).execute();
    expect((await runDueJobs(ctx.db, { runAt: '06:15', expiryLeadDays: 30, now: late })).filter((o) => o.companyId === s.companyId).map((o) => o.job)).toEqual(['EXPIRY_ALERTS']);
    await where.set({ status: 'FAILED', attempts: 3 }).execute();
    expect((await runDueJobs(ctx.db, { runAt: '06:15', expiryLeadDays: 30, now: late })).filter((o) => o.companyId === s.companyId)).toEqual([]);
    // A run that is still in progress elsewhere is left alone.
    await where.set({ status: 'RUNNING', attempts: 1, started_at: new Date() }).execute();
    expect((await runDueJobs(ctx.db, { runAt: '06:15', expiryLeadDays: 30, now: late })).filter((o) => o.companyId === s.companyId)).toEqual([]);

    // Suspended companies are skipped.
    await ctx.db.updateTable('companies').set({ status: 'SUSPENDED' }).where('id', '=', s.companyId).execute();
    expect((await runDueJobs(ctx.db, { runAt: '06:15', expiryLeadDays: 30, now: new Date('2031-03-04T01:00:00Z') })).filter((o) => o.companyId === s.companyId)).toEqual([]);
  });
});
