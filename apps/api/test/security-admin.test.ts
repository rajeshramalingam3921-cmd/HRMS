import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentStep, hotp } from '../src/auth/totp.js';
import { notify } from '../src/lib/notify.js';
import { createTenant, login, PASSWORD, setupApp, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;
let other: Tenant;

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'sec');
  other = await createTenant(ctx.db, 'secB');
});
afterAll(async () => ctx.close());

const rawLogin = (email: string, password = PASSWORD) =>
  ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });

describe('TOTP', () => {
  it('matches the RFC 6238 SHA-1 test vector', () => {
    // RFC 6238 Appendix B: secret "12345678901234567890", T=59s → 94287082 (8 digits); 6-digit form is 287082.
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    expect(hotp(secret, Math.floor(59 / 30))).toBe('287082');
  });
});

describe('multi-factor authentication', () => {
  it('enrols, requires a second factor, rejects replay, accepts a recovery code once', async () => {
    const email = t.users.HR_EXECUTIVE!.email;
    const c = await login(ctx.app, email);
    const setup = await c.post('/api/auth/mfa/setup');
    expect(setup.status).toBe(200);
    expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    const secret = setup.body.secret as string;

    expect((await c.post('/api/auth/mfa/enable', { code: '000000' })).status).toBe(400);
    const code = hotp(secret, currentStep());
    const en = await c.post('/api/auth/mfa/enable', { code });
    expect(en.status).toBe(200);
    expect(en.body.recoveryCodes).toHaveLength(8);
    const stored = await ctx.db.selectFrom('users').select(['mfa_secret_enc', 'mfa_recovery_hashes']).where('email', '=', email).executeTakeFirstOrThrow();
    expect(stored.mfa_secret_enc).not.toContain(secret); // encrypted at rest
    expect(stored.mfa_recovery_hashes.join()).not.toContain(en.body.recoveryCodes[0]);

    // Password alone no longer signs in.
    const step1 = await rawLogin(email);
    expect(step1.json()).toMatchObject({ mfaRequired: true });
    expect(step1.cookies.find((x) => x.name === 'pos_session')).toBeUndefined();
    const token = step1.json().challengeToken;

    // Same code as used for enrolment is a replay → rejected.
    const replay = await ctx.app.inject({ method: 'POST', url: '/api/auth/mfa/verify', payload: { challengeToken: token, code } });
    expect(replay.statusCode).toBe(401);

    const rc = en.body.recoveryCodes[0] as string;
    const ok = await ctx.app.inject({ method: 'POST', url: '/api/auth/mfa/verify', payload: { challengeToken: token, code: rc } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user.mfaEnabled).toBe(true);
    // Challenge is single-use; recovery code is single-use.
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/mfa/verify', payload: { challengeToken: token, code: rc } })).statusCode).toBe(401);
    const again = (await rawLogin(email)).json().challengeToken;
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/mfa/verify', payload: { challengeToken: again, code: rc } })).statusCode).toBe(401);
  });

  it('locks a challenge after repeated wrong codes', async () => {
    const email = t.users.HR_EXECUTIVE!.email;
    const token = (await rawLogin(email)).json().challengeToken;
    for (let i = 0; i < 5; i++) await ctx.app.inject({ method: 'POST', url: '/api/auth/mfa/verify', payload: { challengeToken: token, code: '123456' } });
    const row = await ctx.db.selectFrom('users').select('mfa_secret_enc').where('email', '=', email).executeTakeFirstOrThrow();
    const secret = ctx.app.encryptor.decrypt(row.mfa_secret_enc!);
    const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/mfa/verify', payload: { challengeToken: token, code: hotp(secret, currentStep() + 1) } });
    expect(r.statusCode).toBe(401);
  });
});

describe('user administration', () => {
  it('only user managers can list or add users', async () => {
    for (const role of ['HR_ADMIN', 'EMPLOYEE', 'AUDITOR']) {
      const c = await login(ctx.app, t.users[role]!.email);
      expect((await c.get('/api/users')).status, role).toBe(403);
    }
  });

  it('invites a user, the invite sets a password, and the user can sign in', async () => {
    const admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
    const r = await admin.post('/api/users', { email: 'new.person@test.local', fullName: 'New Person', role: 'EMPLOYEE', employeeId: t.employees.sales });
    expect(r.status).toBe(201);
    const token = new URL(r.body.invite.url).hash.replace('#token=', '');
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, newPassword: 'weak' } })).statusCode).toBe(400);
    const set = await ctx.app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, newPassword: 'Brand-New-Pass1' } });
    expect(set.statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, newPassword: 'Brand-New-Pass2' } })).statusCode).toBe(400);
    const c = await login(ctx.app, 'new.person@test.local', 'Brand-New-Pass1');
    const me = await c.get('/api/auth/me');
    expect(me.body.employeeId).toBe(t.employees.sales);
    expect(me.body.activeCompany.role).toBe('EMPLOYEE');
  });

  it('refuses to assign Super Administrator and to change own role', async () => {
    const admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
    expect((await admin.post('/api/users', { email: 'x@test.local', fullName: 'X', role: 'SUPER_ADMIN' })).status).toBe(400);
    expect((await admin.patch(`/api/users/${t.users.COMPANY_ADMIN!.userId}`, { role: 'EMPLOYEE' })).status).toBe(403);
  });

  it('changing a role takes effect immediately; suspension ends access', async () => {
    const admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
    const target = await login(ctx.app, t.users.RECRUITER!.email);
    expect((await target.get('/api/audit-logs')).status).toBe(403);
    await admin.patch(`/api/users/${t.users.RECRUITER!.userId}`, { role: 'AUDITOR' });
    expect((await target.get('/api/audit-logs')).status).toBe(200);
    await admin.patch(`/api/users/${t.users.RECRUITER!.userId}`, { membershipStatus: 'SUSPENDED' });
    expect((await target.get('/api/employees')).status).toBe(401);
    expect((await rawLogin(t.users.RECRUITER!.email)).json().activeCompany).toBeNull();
    await admin.patch(`/api/users/${t.users.RECRUITER!.userId}`, { membershipStatus: 'ACTIVE', role: 'RECRUITER' });
  });

  it('cannot manage users of another company', async () => {
    const admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
    expect((await admin.patch(`/api/users/${other.users.EMPLOYEE!.userId}`, { role: 'HR_ADMIN' })).status).toBe(404);
    expect((await admin.post(`/api/users/${other.users.EMPLOYEE!.userId}/reset-link`)).status).toBe(404);
    expect((await admin.post('/api/users', { email: 'y@test.local', fullName: 'Y', role: 'EMPLOYEE', employeeId: other.employees.dev })).status).toBe(400);
  });

  it('reset link works once and signs out existing sessions', async () => {
    const admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
    const victim = await login(ctx.app, t.users.AUDITOR!.email);
    const link = await admin.post(`/api/users/${t.users.AUDITOR!.userId}/reset-link`);
    const token = new URL(link.body.url).hash.replace('#token=', '');
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, newPassword: 'Reset-Pass-2026' } })).statusCode).toBe(200);
    expect((await victim.get('/api/auth/me')).status).toBe(401);
    await login(ctx.app, t.users.AUDITOR!.email, 'Reset-Pass-2026');
  });
});

describe('sessions', () => {
  it('lists own sessions and revokes another one', async () => {
    const a = await login(ctx.app, t.users.TEAM_LEADER!.email);
    const b = await login(ctx.app, t.users.TEAM_LEADER!.email);
    const list = await a.get('/api/auth/sessions');
    const otherSession = list.body.find((s: any) => !s.current);
    expect(list.body.some((s: any) => s.current)).toBe(true);
    expect((await a.post(`/api/auth/sessions/${otherSession.id}/revoke`)).status).toBe(200);
    expect((await b.get('/api/auth/me')).status).toBe(401);
    // Cannot revoke someone else's session.
    const c = await login(ctx.app, t.users.EMPLOYEE!.email);
    const mine = (await c.get('/api/auth/sessions')).body[0];
    expect((await a.post(`/api/auth/sessions/${mine.id}/revoke`)).status).toBe(404);
  });
});

describe('notifications', () => {
  it('are private to the recipient and company', async () => {
    await notify(ctx.db, { companyId: t.companyId, userId: t.users.EMPLOYEE!.userId, type: 'test', title: 'Hello' });
    const mine = await login(ctx.app, t.users.EMPLOYEE!.email);
    const n = await mine.get('/api/notifications');
    expect(n.body.unread).toBe(1);
    const lead = await login(ctx.app, t.users.TEAM_LEADER!.email);
    expect((await lead.get('/api/notifications')).body.items).toHaveLength(0);
    await lead.post(`/api/notifications/${n.body.items[0].id}/read`);
    expect((await mine.get('/api/notifications')).body.unread).toBe(1);
    await mine.post('/api/notifications/read-all');
    expect((await mine.get('/api/notifications')).body.unread).toBe(0);
  });
});
