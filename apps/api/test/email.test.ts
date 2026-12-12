import type { AddressInfo } from 'node:net';
import { SMTPServer } from 'smtp-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { MAX_ATTEMPTS, recipientBlockReason, type EmailTransport, type OutgoingMessage } from '../src/lib/email.js';
import { createTenant, login, setupApp, type Tenant } from './helpers.js';

/** Messages are only ever sent to this local fake SMTP server; nothing leaves the machine. */
interface Received { from: string; to: string[]; raw: string }
const received: Received[] = [];
let smtp: SMTPServer;
let smtpPort = 0;
const MAIL_DOMAIN = 'peopleos-mailtest.com';

beforeAll(async () => {
  smtp = new SMTPServer({
    disabledCommands: ['STARTTLS'],
    allowInsecureAuth: true,
    onAuth(auth, _session, cb) {
      if (auth.username === 'mailer' && auth.password === 'smtp-test-secret') return cb(null, { user: 'mailer' });
      return cb(new Error('Invalid credentials'));
    },
    onData(stream, session, cb) {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        received.push({
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
          to: session.envelope.rcptTo.map((r) => r.address),
          raw: Buffer.concat(chunks).toString('utf8'),
        });
        cb();
      });
    },
  });
  await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
  smtpPort = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => { await new Promise<void>((resolve) => smtp.close(() => resolve())); });

const smtpEnv = () => ({
  EMAIL_DELIVERY: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtpPort), SMTP_REQUIRE_TLS: 'false',
  SMTP_USER: 'mailer', SMTP_PASSWORD: 'smtp-test-secret', EMAIL_FROM: 'PeopleOS <no-reply@peopleos-mailtest.com>',
});

/** Quoted-printable bodies wrap long lines; undo that to read the link. */
const decodeQp = (raw: string) => raw.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
const tokenFrom = (raw: string) => decodeQp(raw).match(/reset-password#token=([A-Za-z0-9_-]+)/)?.[1];

describe('configuration', () => {
  it('is off by default and refuses an incomplete SMTP setup', () => {
    expect(loadConfig({ ...process.env, EMAIL_DELIVERY: undefined }).EMAIL_DELIVERY).toBe('off');
    expect(() => loadConfig({ ...process.env, EMAIL_DELIVERY: 'smtp', SMTP_HOST: '', EMAIL_FROM: '' })).toThrow(/SMTP_HOST, EMAIL_FROM/);
    expect(() => loadConfig({ ...process.env, EMAIL_DELIVERY: 'smtp', SMTP_HOST: 'h', EMAIL_FROM: 'a@b.in', SMTP_USER: 'u', SMTP_PASSWORD: '' }))
      .toThrow(/SMTP_PASSWORD/);
    // The error names variables, never values.
    try { loadConfig({ ...process.env, EMAIL_DELIVERY: 'smtp', SMTP_HOST: '', EMAIL_FROM: '', SMTP_USER: 'leaky-user' }); } catch (e) {
      expect(String(e)).not.toContain('leaky-user');
    }
  });

  it('never emails reserved test or demo domains, and honours the allow-list', () => {
    expect(recipientBlockReason('a@demo.peopleos.local', undefined)).toMatch(/Reserved/);
    expect(recipientBlockReason('a@example.com', undefined)).toMatch(/Reserved/);
    expect(recipientBlockReason('a@x.test', undefined)).toMatch(/Reserved/);
    expect(recipientBlockReason('a@acme.in', undefined)).toBeNull();
    expect(recipientBlockReason('a@acme.in', ['nuvyentra.com'])).toMatch(/EMAIL_ALLOWED_DOMAINS/);
    expect(recipientBlockReason('a@hr.nuvyentra.com', ['nuvyentra.com'])).toBeNull();
    expect(recipientBlockReason('a@evilnuvyentra.com', ['nuvyentra.com'])).not.toBeNull();
    expect(recipientBlockReason('a@b.in, c@d.in', undefined)).toMatch(/valid/);
  });
});

describe('with email off', () => {
  let ctx: Awaited<ReturnType<typeof setupApp>>;
  let t: Tenant;
  beforeAll(async () => { ctx = await setupApp({ EMAIL_DELIVERY: 'off' }); t = await createTenant(ctx.db, 'mailoff'); });
  afterAll(async () => ctx.close());

  it('shows the link to the administrator, queues nothing and offers no self-service reset', async () => {
    const admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
    const r = await admin.post('/api/users', { email: `off.person@${MAIL_DOMAIN}`, fullName: 'Off Person', role: 'EMPLOYEE' });
    expect(r.status).toBe(201);
    expect(r.body.invite).toMatchObject({ delivery: 'LINK', notEmailedReason: null });
    expect(r.body.invite.url).toContain('/reset-password#token=');
    const rows = await ctx.db.selectFrom('email_outbox').select('id').where('company_id', '=', t.companyId).execute();
    expect(rows).toHaveLength(0);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/options' })).json()).toEqual({ passwordResetByEmail: false });
    const f = await ctx.app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { email: t.users.EMPLOYEE!.email } });
    expect(f.statusCode).toBe(404);
    expect((await admin.get('/api/users/email-log')).body).toEqual({ enabled: false, items: [] });
  });
});

describe('with SMTP delivery', () => {
  let ctx: Awaited<ReturnType<typeof setupApp>>;
  let t: Tenant;
  let other: Tenant;
  beforeAll(async () => {
    ctx = await setupApp(smtpEnv());
    t = await createTenant(ctx.db, 'mail');
    other = await createTenant(ctx.db, 'mailB');
  });
  afterAll(async () => ctx.close());

  it('emails an invitation over SMTP, never returns the link, and keeps the body encrypted until sent', async () => {
    const admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
    const to = `ravi.kumar@${MAIL_DOMAIN}`;
    const r = await admin.post('/api/users', { email: to, fullName: 'Ravi Kumar', role: 'EMPLOYEE' });
    expect(r.status).toBe(201);
    expect(r.body.invite).toMatchObject({ delivery: 'EMAIL', email: to });
    expect(JSON.stringify(r.body)).not.toMatch(/token|reset-password/);

    const row = await ctx.db.selectFrom('email_outbox').selectAll().where('to_address', '=', to).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'QUEUED', kind: 'INVITE', company_id: t.companyId });
    expect(row.body_enc).toMatch(/^v1\./);
    expect(row.body_enc).not.toContain('reset-password');

    const before = received.length;
    const res = await ctx.app.email!.deliverDue();
    expect(res.sent).toBe(1);
    const msg = received.slice(before).find((m) => m.to.includes(to))!;
    expect(msg.from).toBe('no-reply@peopleos-mailtest.com');
    expect(msg.raw).toMatch(/Subject: You have been invited to PeopleOS/);
    const company = await ctx.db.selectFrom('companies').select('name').where('id', '=', t.companyId).executeTakeFirstOrThrow();
    expect(decodeQp(msg.raw)).toContain(`access to ${company.name} on NUVYENTRA PeopleOS`);

    const after = await ctx.db.selectFrom('email_outbox').selectAll().where('id', '=', row.id).executeTakeFirstOrThrow();
    expect(after.status).toBe('SENT');
    expect(after.body_enc).toBeNull();
    expect(after.sent_at).not.toBeNull();

    // The emailed link works once.
    const token = tokenFrom(msg.raw)!;
    expect(token).toBeTruthy();
    const set = await ctx.app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, newPassword: 'Mail-Invite-Pass1' } });
    expect(set.statusCode).toBe(200);
    await login(ctx.app, to, 'Mail-Invite-Pass1');

    const audit = await ctx.db.selectFrom('audit_logs').select(['metadata']).where('action', '=', 'user.invite_issued')
      .where('company_id', '=', t.companyId).executeTakeFirstOrThrow();
    expect(audit.metadata).toMatchObject({ delivery: 'EMAIL' });
    expect(JSON.stringify(audit.metadata)).not.toContain(token);
  });

  it('falls back to a one-time link for addresses that may not be emailed', async () => {
    const admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
    const r = await admin.post(`/api/users/${t.users.AUDITOR!.userId}/reset-link`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ delivery: 'LINK', notEmailedReason: expect.stringMatching(/Reserved/) });
    const row = await ctx.db.selectFrom('email_outbox').selectAll().where('user_id', '=', t.users.AUDITOR!.userId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'SKIPPED', body_enc: null });
  });

  it('shows the delivery log to user managers only, for their own company, without bodies or links', async () => {
    const admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
    const log = await admin.get('/api/users/email-log');
    expect(log.status).toBe(200);
    expect(log.body.enabled).toBe(true);
    expect(log.body.items.map((i: { status: string }) => i.status).sort()).toEqual(['SENT', 'SKIPPED']);
    expect(JSON.stringify(log.body)).not.toMatch(/token|body/i);
    const hr = await login(ctx.app, t.users.HR_EXECUTIVE!.email);
    expect((await hr.get('/api/users/email-log')).status).toBe(403);
    const otherAdmin = await login(ctx.app, other.users.COMPANY_ADMIN!.email);
    expect((await otherAdmin.get('/api/users/email-log')).body.items).toHaveLength(0);
  });

  it('self-service reset answers the same for every address and emails only active accounts, once per 5 minutes', async () => {
    const to = `ravi.kumar@${MAIL_DOMAIN}`; // set up by the invitation test
    const ask = (email: string) => ctx.app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { email } });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/options' })).json()).toEqual({ passwordResetByEmail: true });

    const unknown = await ask(`nobody@${MAIL_DOMAIN}`);
    const known = await ask(to.toUpperCase());
    expect(unknown.statusCode).toBe(200);
    expect(known.json()).toEqual(unknown.json());
    expect(JSON.stringify(known.json())).not.toMatch(/token/);

    const resets = () => ctx.db.selectFrom('email_outbox').select(['id']).where('kind', '=', 'PASSWORD_RESET').where('to_address', '=', to).execute();
    expect(await resets()).toHaveLength(1);
    await ask(to);
    expect(await resets()).toHaveLength(1);

    const before = received.length;
    expect((await ctx.app.email!.deliverDue()).sent).toBe(1);
    const msg = received.slice(before).find((m) => m.to.includes(to))!;
    expect(msg.raw).toMatch(/Subject: Reset your PeopleOS password/);
    const token = tokenFrom(msg.raw)!;
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, newPassword: 'Mail-Reset-Pass2' } })).statusCode).toBe(200);
    await login(ctx.app, to, 'Mail-Reset-Pass2');

    // A disabled account gets nothing.
    await ctx.db.updateTable('users').set({ status: 'DISABLED' }).where('email', '=', to).execute();
    await ctx.db.deleteFrom('email_outbox').where('to_address', '=', to).where('kind', '=', 'PASSWORD_RESET').execute();
    await ask(to);
    expect(await resets()).toHaveLength(0);
  });
});

describe('retries', () => {
  let ctx: Awaited<ReturnType<typeof setupApp>>;
  let t: Tenant;
  let failing = true;
  const sent: OutgoingMessage[] = [];
  const transport: EmailTransport = {
    send: async (m) => {
      if (failing) throw new Error('421 Service not available\r\nclosing channel');
      sent.push(m);
    },
  };
  beforeAll(async () => {
    ctx = await setupApp({ ...smtpEnv(), EMAIL_ALLOWED_DOMAINS: MAIL_DOMAIN }, { emailTransport: transport });
    t = await createTenant(ctx.db, 'mailretry');
  });
  afterAll(async () => ctx.close());

  it('retries with backoff, then gives up and clears the body', async () => {
    const admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
    const to = `asha.menon@${MAIL_DOMAIN}`;
    expect((await admin.post('/api/users', { email: to, fullName: 'Asha Menon', role: 'EMPLOYEE' })).body.invite.delivery).toBe('EMAIL');
    const get = () => ctx.db.selectFrom('email_outbox').selectAll().where('to_address', '=', to).executeTakeFirstOrThrow();

    let now = new Date();
    expect(await ctx.app.email!.deliverDue(20, now)).toMatchObject({ retrying: 1 });
    let row = await get();
    expect(row).toMatchObject({ status: 'QUEUED', attempts: 1, last_error: '421 Service not available closing channel' });
    expect(new Date(row.next_attempt_at).getTime()).toBeGreaterThan(now.getTime());
    // Not due yet: nothing is attempted.
    expect(await ctx.app.email!.deliverDue(20, now)).toMatchObject({ retrying: 0, failed: 0 });

    for (let i = 2; i <= MAX_ATTEMPTS; i++) {
      now = new Date(new Date(row.next_attempt_at).getTime() + 1000);
      await ctx.app.email!.deliverDue(20, now);
      row = await get();
    }
    expect(row).toMatchObject({ status: 'FAILED', attempts: MAX_ATTEMPTS, body_enc: null });
    expect(sent).toHaveLength(0);

    // A second invite after the server recovers is delivered.
    failing = false;
    expect((await admin.post(`/api/users/${row.user_id}/reset-link`)).body.delivery).toBe('EMAIL');
    expect((await ctx.app.email!.deliverDue()).sent).toBe(1);
    expect(sent[0]!.to).toBe(to);
  });

  it('does not email domains outside EMAIL_ALLOWED_DOMAINS', async () => {
    const admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
    const r = await admin.post('/api/users', { email: 'someone@acme-elsewhere.in', fullName: 'Someone Else', role: 'EMPLOYEE' });
    expect(r.body.invite).toMatchObject({ delivery: 'LINK', notEmailedReason: 'Domain not in EMAIL_ALLOWED_DOMAINS' });
  });
});
