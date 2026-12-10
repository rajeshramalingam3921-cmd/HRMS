import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant, login, PASSWORD, setupApp, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'auth');
});
afterAll(async () => ctx.close());

describe('authentication', () => {
  it('health check reports database status without auth', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: 'ok', database: 'ok' });
  });

  it('rejects unauthenticated access', async () => {
    for (const url of ['/api/auth/me', '/api/employees', '/api/dashboard/summary', '/api/departments']) {
      const r = await ctx.app.inject({ method: 'GET', url });
      expect(r.statusCode, url).toBe(401);
    }
  });

  it('returns the same generic error for unknown users and wrong passwords', async () => {
    const a = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'nobody@test.local', password: 'x' } });
    const b = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: t.users.AUDITOR!.email, password: 'wrong' } });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().error.message).toBe(b.json().error.message);
  });

  it('logs in, sets a hardened cookie, and never returns the password hash', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: t.users.HR_ADMIN!.email, password: PASSWORD } });
    expect(r.statusCode).toBe(200);
    const c = r.cookies.find((x) => x.name === 'pos_session')!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');
    expect(r.body).not.toContain('scrypt$');
    expect(r.json().activeCompany.role).toBe('HR_ADMIN');
    expect(r.json().permissions).toContain('employee.sensitive.read');
  });

  it('locks the account after repeated failures', async () => {
    const email = t.users.RECRUITER!.email;
    for (let i = 0; i < 5; i++) {
      await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'wrong' } });
    }
    const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
    expect(r.statusCode).toBe(401);
    await ctx.db.updateTable('users').set({ locked_until: null }).where('email', '=', email).execute();
  });

  it('requires a CSRF token for state-changing requests', async () => {
    const c = await login(ctx.app, t.users.HR_ADMIN!.email);
    const noToken = await ctx.app.inject({ method: 'POST', url: '/api/branches', headers: { cookie: c.cookie },
      payload: { name: 'X', code: 'X1' } });
    expect(noToken.statusCode).toBe(403);
    const badToken = await ctx.app.inject({ method: 'POST', url: '/api/branches', headers: { cookie: c.cookie, 'x-csrf-token': 'nope' },
      payload: { name: 'X', code: 'X1' } });
    expect(badToken.statusCode).toBe(403);
    const ok = await c.post('/api/branches', { name: 'X', code: 'X1' });
    expect(ok.status).toBe(201);
  });

  it('logout revokes the session server-side', async () => {
    const c = await login(ctx.app, t.users.AUDITOR!.email);
    expect((await c.post('/api/auth/logout')).status).toBe(200);
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });

  it('password change revokes other sessions and enforces strength', async () => {
    const email = t.users.PAYROLL_MANAGER!.email;
    const a = await login(ctx.app, email);
    const b = await login(ctx.app, email);
    expect((await a.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'short' })).status).toBe(400);
    const r = await a.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'NewPassword-2026' });
    expect(r.status).toBe(200);
    expect((await a.get('/api/auth/me')).status).toBe(200);
    expect((await b.get('/api/auth/me')).status).toBe(401);
  });

  it('rate-limits login attempts', async () => {
    const limited = await setupApp({ LOGIN_RATE_LIMIT_PER_MINUTE: '3' });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) {
        const r = await limited.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'x@test.local', password: 'x' } });
        codes.push(r.statusCode);
      }
      expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
      expect(codes.at(-1)).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
