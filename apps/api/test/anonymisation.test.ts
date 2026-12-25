import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { LocalFileStorage } from '../src/lib/storage.js';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let dir: string;
let t: Tenant, other: Tenant;
let hr: Client, admin: Client, hrExec: Client, leaver: Client;
let leaverId: string, fileKey: string, docId: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'peopleos-anon-'));
  ctx = await setupApp({ FILE_STORAGE_DIR: dir });
  t = await createTenant(ctx.db, 'anon');
  other = await createTenant(ctx.db, 'anonB');
  hr = await login(ctx.app, t.users.HR_ADMIN!.email);
  admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
  hrExec = await login(ctx.app, t.users.HR_EXECUTIVE!.email);
  leaver = await login(ctx.app, t.users.EMPLOYEE!.email); // creates a live session for the person who will be anonymised
  leaverId = t.users.EMPLOYEE!.employeeId!;
  const db = ctx.db;

  // The leaver: exited in 2019, with personal data across modules.
  await db.updateTable('employees').set({
    date_of_joining: '2015-01-01', status: 'EXITED', exit_date: '2019-06-30', exit_reason: 'Moved abroad for family reasons',
    personal_email: 'leaver@home.example', work_email: 'leaver@work.example', address_line: '12 Lake Road', city: 'Madurai', gender: 'FEMALE',
  }).where('id', '=', leaverId).execute();
  await db.insertInto('emergency_contacts').values({ company_id: t.companyId, employee_id: leaverId, name: 'Spouse', relationship: 'Spouse', phone: '+919811111111' }).execute();
  await db.insertInto('employee_payment_details').values({ company_id: t.companyId, employee_id: leaverId, account_holder: 'Leaver', account_number_enc: 'x', account_last4: '1111', ifsc: 'SBIN0000001' }).execute();
  await db.insertInto('attendance_records').values({ company_id: t.companyId, employee_id: leaverId, date: '2019-06-01', check_in_ip: '203.0.113.7' }).execute();
  const lt = await db.insertInto('leave_types').values({ company_id: t.companyId, code: 'SL', name: 'Sick leave', annual_entitlement: '12' } as never).returning('id').executeTakeFirstOrThrow();
  await db.insertInto('leave_requests').values({
    company_id: t.companyId, employee_id: leaverId, leave_type_id: lt.id, start_date: '2019-05-02', end_date: '2019-05-02', days: '1', reason: 'Hospital visit for surgery', status: 'APPROVED',
  } as never).execute();
  const ticket = await db.insertInto('helpdesk_tickets').values({
    company_id: t.companyId, raised_by: t.users.EMPLOYEE!.userId, employee_id: leaverId, category: 'PAYROLL', subject: 'Salary for my medical leave',
    description: 'Details about my condition', priority: 'LOW', due_at: new Date(),
  }).returning('id').executeTakeFirstOrThrow();
  await db.insertInto('ticket_comments').values({ company_id: t.companyId, ticket_id: ticket.id, author_user_id: t.users.HR_ADMIN!.userId, body: 'Noted your diagnosis' }).execute();
  // An uploaded document, stored on disk.
  fileKey = randomBytes(24).toString('hex');
  await new LocalFileStorage(dir).put(fileKey, Buffer.from('encrypted bytes'));
  const f = await db.insertInto('stored_files').values({
    company_id: t.companyId, storage_key: fileKey, original_name: 'passport.pdf', content_type: 'application/pdf', size_bytes: 15, sha256: 'a'.repeat(64), uploaded_by: null,
  }).returning('id').executeTakeFirstOrThrow();
  docId = (await db.insertInto('employee_documents').values({ company_id: t.companyId, employee_id: leaverId, file_id: f.id, category: 'ID_PROOF', title: 'Passport' })
    .returning('id').executeTakeFirstOrThrow()).id;
  await db.insertInto('notifications').values({ company_id: t.companyId, user_id: t.users.EMPLOYEE!.userId, type: 'x', title: 'Hello' }).execute();
});
afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('anonymisation of former employees', () => {
  it('is off until a retention period is set, and only privacy managers can use it', async () => {
    const o = await hr.get('/api/privacy');
    expect(o.status).toBe(200);
    expect(o.body.retentionYears).toBeNull();
    expect(o.body.candidates).toEqual([]);
    expect((await hr.post('/api/privacy/anonymisations', { employeeId: leaverId, reason: 'Retention ended' })).status).toBe(409);
    expect((await hrExec.get('/api/privacy')).status).toBe(403);
    expect((await hrExec.put('/api/privacy/settings', { retentionYears: 1 })).status).toBe(403);
    expect((await hr.put('/api/privacy/settings', { retentionYears: 0 })).status).toBe(400);
    expect((await hr.put('/api/privacy/settings', { retentionYears: 5 })).status).toBe(200);
    const audit = await ctx.db.selectFrom('audit_logs').select('metadata').where('action', '=', 'privacy.retention_changed').where('company_id', '=', t.companyId).executeTakeFirstOrThrow();
    expect(audit.metadata).toMatchObject({ from: null, to: 5 });
  });

  it('lists only people past the retention period, with what blocks them', async () => {
    // Sales exited recently: not due. A draft settlement would block anyway.
    await ctx.db.updateTable('employees').set({ status: 'EXITED', exit_date: '2026-01-31' }).where('id', '=', t.employees.sales).execute();
    const o = (await hr.get('/api/privacy')).body;
    expect(o.candidates.map((c: any) => c.employeeId)).toEqual([leaverId]);
    expect(o.candidates[0]).toMatchObject({ exitDate: '2019-06-30', eligibleSince: '2024-06-30', blockers: [] });
    expect((await hr.post('/api/privacy/anonymisations', { employeeId: t.employees.sales, reason: 'Too early' })).status).toBe(409);
    expect((await hr.post('/api/privacy/anonymisations', { employeeId: t.employees.lead, reason: 'Still employed' })).status).toBe(409);
    expect((await hr.post('/api/privacy/anonymisations', { employeeId: other.users.EMPLOYEE!.employeeId, reason: 'Other company' })).status).toBe(404);

    const s = await ctx.db.insertInto('final_settlements').values({ company_id: t.companyId, employee_id: leaverId, last_working_day: '2019-06-30', inputs: '{}', warnings: '[]' })
      .returning('id').executeTakeFirstOrThrow();
    expect((await hr.get('/api/privacy')).body.candidates[0].blockers).toEqual(['OPEN_SETTLEMENT']);
    expect((await hr.post('/api/privacy/anonymisations', { employeeId: leaverId, reason: 'Retention ended' })).status).toBe(409);
    await ctx.db.updateTable('final_settlements').set({ status: 'CANCELLED', cancelled_by: t.users.HR_ADMIN!.userId, cancel_reason: 'Duplicate' }).where('id', '=', s.id).execute();
  });

  it('needs a second person, who must retype the employee code', async () => {
    const req = await hr.post('/api/privacy/anonymisations', { employeeId: leaverId, reason: 'Five-year retention ended' });
    expect(req.status).toBe(201);
    expect((await hr.post('/api/privacy/anonymisations', { employeeId: leaverId, reason: 'Again please' })).status).toBe(409);
    const id = req.body.id;
    expect((await admin.get('/api/notifications')).body.items.some((n: any) => /second approval/.test(n.title))).toBe(true);
    expect((await hr.get('/api/notifications')).body.items.some((n: any) => /second approval/.test(n.title))).toBe(false);
    expect((await hr.post(`/api/privacy/anonymisations/${id}/decision`, { decision: 'APPROVE', confirmEmployeeCode: 'D1' })).status).toBe(403);
    expect((await hrExec.post(`/api/privacy/anonymisations/${id}/decision`, { decision: 'APPROVE', confirmEmployeeCode: 'D1' })).status).toBe(403);
    const wrong = await admin.post(`/api/privacy/anonymisations/${id}/decision`, { decision: 'APPROVE', confirmEmployeeCode: 'D2' });
    expect(wrong.status).toBe(400);
    expect((await ctx.db.selectFrom('employees').select('first_name').where('id', '=', leaverId).executeTakeFirstOrThrow()).first_name).toBe('Dev');

    const ok = await admin.post(`/api/privacy/anonymisations/${id}/decision`, { decision: 'APPROVE', confirmEmployeeCode: 'D1' });
    expect(ok.status).toBe(200);
    expect(ok.body.filesNotDeleted).toBe(0);
    expect((await admin.post(`/api/privacy/anonymisations/${id}/decision`, { decision: 'APPROVE', confirmEmployeeCode: 'D1' })).status).toBe(409);
  });

  it('removes personal data and files, keeps the employment record, and shuts the account', async () => {
    const db = ctx.db;
    const e = await db.selectFrom('employees').selectAll().where('id', '=', leaverId).executeTakeFirstOrThrow();
    expect(e).toMatchObject({
      employee_code: 'D1', first_name: 'Former employee', last_name: '', status: 'EXITED', exit_date: '2019-06-30', date_of_joining: '2015-01-01',
      personal_email: null, work_email: null, personal_phone: null, date_of_birth: null, gender: null, address_line: null, city: null, exit_reason: null, user_id: null,
    });
    expect(e.anonymised_at).not.toBeNull();
    expect(await db.selectFrom('emergency_contacts').select('id').where('employee_id', '=', leaverId).execute()).toEqual([]);
    expect(await db.selectFrom('employee_payment_details').select('employee_id').where('employee_id', '=', leaverId).execute()).toEqual([]);
    expect((await db.selectFrom('attendance_records').select(['check_in_ip', 'date']).where('employee_id', '=', leaverId).executeTakeFirstOrThrow())).toEqual({ check_in_ip: null, date: '2019-06-01' });
    const leave = await db.selectFrom('leave_requests').select(['reason', 'days', 'status']).where('employee_id', '=', leaverId).executeTakeFirstOrThrow();
    expect(leave.reason).toBeNull();
    expect(leave.status).toBe('APPROVED');
    const ticket = await db.selectFrom('helpdesk_tickets').select(['id', 'subject', 'description']).where('employee_id', '=', leaverId).executeTakeFirstOrThrow();
    expect([ticket.subject, ticket.description]).toEqual(['[removed]', '[removed]']);
    expect((await db.selectFrom('ticket_comments').select('body').where('ticket_id', '=', ticket.id).executeTakeFirstOrThrow()).body).toBe('[removed]');
    const doc = await db.selectFrom('employee_documents').select(['title', 'status']).where('id', '=', docId).executeTakeFirstOrThrow();
    expect(doc).toEqual({ title: '[removed]', status: 'ARCHIVED' });
    expect(existsSync(join(dir, fileKey.slice(0, 2), fileKey))).toBe(false);
    const dl = await ctx.app.inject({ method: 'GET', url: `/api/documents/${docId}/download`, headers: { cookie: hr.cookie } });
    expect([404, 410]).toContain(dl.statusCode);

    const u = await db.selectFrom('users').selectAll().where('id', '=', t.users.EMPLOYEE!.userId).executeTakeFirstOrThrow();
    expect(u).toMatchObject({ status: 'DISABLED', full_name: 'Former employee', mfa_secret_enc: null });
    expect(u.email).toMatch(/^anonymised-.+@invalid\.local$/);
    expect(await db.selectFrom('sessions').select('id').where('user_id', '=', u.id).execute()).toEqual([]);
    expect(await db.selectFrom('notifications').select('id').where('user_id', '=', u.id).execute()).toEqual([]);
    expect((await leaver.get('/api/auth/me')).status).toBe(401);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: t.users.EMPLOYEE!.email, password: 'Correct-Horse-9' } })).statusCode).toBe(401);

    // Still not reversible through the normal guards: an archived document cannot be edited outside anonymisation.
    await expect(sql`UPDATE employee_documents SET title = 'x' WHERE id = ${docId}`.execute(db)).rejects.toThrow(/archived document/);

    const actions = (await db.selectFrom('audit_logs').select('action').where('company_id', '=', t.companyId).where('action', 'like', 'privacy.%').execute()).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['privacy.anonymisation_requested', 'privacy.employee_anonymised']));
    const done = (await hr.get('/api/privacy')).body;
    expect(done.candidates).toEqual([]);
    expect(done.requests[0]).toMatchObject({ status: 'COMPLETED', employee: { code: 'D1', name: 'Former employee' } });
    expect(done.requests[0].summary).toMatchObject({ files: 1, documents: 1, emergencyContacts: 1, bankDetails: 1, account: 1 });
    expect((await hr.post('/api/privacy/anonymisations', { employeeId: leaverId, reason: 'Retention ended' })).status).toBe(409);
  });

  it('lets the requester cancel and another person reject', async () => {
    await ctx.db.updateTable('employees').set({ date_of_joining: '2012-01-01', exit_date: '2018-01-31' }).where('id', '=', t.employees.sales).execute();
    const a = (await hr.post('/api/privacy/anonymisations', { employeeId: t.employees.sales, reason: 'Retention ended' })).body.id;
    expect((await admin.post(`/api/privacy/anonymisations/${a}/cancel`)).status).toBe(404);
    expect((await hr.post(`/api/privacy/anonymisations/${a}/cancel`)).status).toBe(200);
    const b = (await hr.post('/api/privacy/anonymisations', { employeeId: t.employees.sales, reason: 'Retention ended' })).body.id;
    expect((await admin.post(`/api/privacy/anonymisations/${b}/decision`, { decision: 'REJECT', note: 'Litigation hold' })).status).toBe(200);
    expect((await ctx.db.selectFrom('employees').select('first_name').where('id', '=', t.employees.sales).executeTakeFirstOrThrow()).first_name).toBe('Sales');
  });
});
