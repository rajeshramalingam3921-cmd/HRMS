import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPersonalData } from '../src/lib/personalData.js';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant, other: Tenant;
let emp: Client, hr: Client, hrExec: Client, lead: Client;

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'priv');
  other = await createTenant(ctx.db, 'privB');
  emp = await login(ctx.app, t.users.EMPLOYEE!.email);
  hr = await login(ctx.app, t.users.HR_ADMIN!.email);
  hrExec = await login(ctx.app, t.users.HR_EXECUTIVE!.email);
  lead = await login(ctx.app, t.users.TEAM_LEADER!.email);
  const me = t.users.EMPLOYEE!.employeeId!;
  await ctx.db.updateTable('employees').set({ personal_email: 'me@home.example', date_of_birth: '1995-04-01', city: 'Chennai' }).where('id', '=', me).execute();
  await ctx.db.insertInto('emergency_contacts').values({ company_id: t.companyId, employee_id: me, name: 'Parent', relationship: 'Father', phone: '+919800000000' }).execute();
  await ctx.db.insertInto('employee_payment_details').values({
    company_id: t.companyId, employee_id: me, account_holder: 'Me', account_number_enc: 'ciphertext-not-exported', account_last4: '4321', ifsc: 'HDFC0000001',
  }).execute();
  await ctx.db.insertInto('compensation_revisions').values({ company_id: t.companyId, employee_id: me, effective_from: '2026-04-01', annual_ctc_paise: 120000000, reason: 'Joining' }).execute();
});
afterAll(async () => ctx.close());

describe('personal data export', () => {
  it('lets an employee download their own data, without secrets, and audits it', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/me/personal-data', headers: { cookie: emp.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="personal-data-.+\.json"$/);
    expect(res.headers['cache-control']).toBe('no-store');
    const d = res.json();
    expect(d.format).toBe('peopleos.personal-data.v1');
    expect(d.profile).toMatchObject({ personalEmail: 'me@home.example', dateOfBirth: '1995-04-01', address: { city: 'Chennai' } });
    expect(d.emergencyContacts).toEqual([{ name: 'Parent', relationship: 'Father', phone: '+919800000000' }]);
    expect(d.bankDetails.accountNumber).toBe('XXXX4321');
    expect(d.compensation).toEqual([{ effectiveFrom: '2026-04-01', annualCtc: '1200000.00', reason: 'Joining' }]);
    const text = res.body;
    expect(text).not.toContain('ciphertext-not-exported');
    expect(text).not.toMatch(/password_hash|\$argon2|mfa_secret|totp_secret|token_hash|account_number_enc/i);
    const pwHash = (await ctx.db.selectFrom('users').select('password_hash').where('id', '=', t.users.EMPLOYEE!.userId).executeTakeFirstOrThrow()).password_hash;
    expect(text).not.toContain(pwHash);
    const audit = await ctx.db.selectFrom('audit_logs').select(['entity_id', 'metadata', 'actor_user_id']).where('action', '=', 'privacy.personal_data_exported')
      .where('company_id', '=', t.companyId).executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ entity_id: t.users.EMPLOYEE!.employeeId, actor_user_id: t.users.EMPLOYEE!.userId, metadata: { requestedBy: 'self', includesPay: true } });
    // The audit entry records the event, never the contents.
    expect(JSON.stringify(audit.metadata)).not.toContain('Chennai');
  });

  it('lets HR with privacy.manage produce it within the tenant only; others are refused', async () => {
    const id = t.users.EMPLOYEE!.employeeId!;
    const r = await hr.get(`/api/employees/${id}/personal-data`);
    expect(r.status).toBe(200);
    expect(r.body.profile.personalEmail).toBe('me@home.example');
    expect((await hrExec.get(`/api/employees/${id}/personal-data`)).status).toBe(403);
    expect((await lead.get(`/api/employees/${id}/personal-data`)).status).toBe(403);
    expect((await emp.get(`/api/employees/${t.employees.manager}/personal-data`)).status).toBe(403);
    expect((await hr.get(`/api/employees/${other.users.EMPLOYEE!.employeeId}/personal-data`)).status).toBe(404);
  });

  it('leaves pay, tax and bank details out for a requester who may not view pay', async () => {
    const d = await buildPersonalData(ctx.db, t.companyId, t.users.EMPLOYEE!.employeeId!, { includePay: false });
    expect(d.compensation).toBeNull();
    expect(d.payslips).toBeNull();
    expect(d.bankDetails).toBeNull();
    expect(d.taxDeclarations).toBeNull();
    expect(d.payOmitted).toBeTruthy();
    expect(d.profile.personalEmail).toBe('me@home.example');
  });
});
