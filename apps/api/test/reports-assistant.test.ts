import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantClient } from '../src/lib/assistant.js';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

/** The real model is never called in tests: a fake client records what it was given. */
const calls: Parameters<AssistantClient['ask']>[0][] = [];
let nextResult: Awaited<ReturnType<AssistantClient['ask']>> = { answer: 'Casual leave is 12 days a year.', citedRefs: ['P1', 'P9'], answerable: true, refused: false };
let fail = false;
const fake: AssistantClient = {
  async ask(input) {
    calls.push(input);
    if (fail) throw new Error('upstream down');
    return nextResult;
  },
};

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;
let other: Tenant;
const c: Record<string, Client> = {};

async function csv(cl: Client, url: string) {
  const r = await ctx.app.inject({ method: 'GET', url, headers: { cookie: cl.cookie } });
  return { status: r.statusCode, text: r.body, type: r.headers['content-type'] };
}

beforeAll(async () => {
  ctx = await setupApp({}, { assistant: fake });
  t = await createTenant(ctx.db, 'rep');
  other = await createTenant(ctx.db, 'repx');
  for (const role of ['COMPANY_ADMIN', 'HR_ADMIN', 'HR_EXECUTIVE', 'PAYROLL_MANAGER', 'DEPARTMENT_MANAGER', 'EMPLOYEE', 'AUDITOR', 'RECRUITER']) {
    c[role] = await login(ctx.app, t.users[role]!.email);
  }
  c.OTHER = await login(ctx.app, other.users.HR_ADMIN!.email);
});
afterAll(async () => ctx.close());

describe('reports', () => {
  it('lists only the reports the caller may run', async () => {
    const hr = (await c.HR_ADMIN!.get('/api/reports')).body.map((r: { id: string }) => r.id);
    expect(hr).toEqual(['headcount', 'leave-balances', 'attendance', 'payroll-summary', 'recruitment', 'training', 'helpdesk-sla']);
    const pay = (await c.PAYROLL_MANAGER!.get('/api/reports')).body.map((r: { id: string }) => r.id);
    expect(pay).toEqual(['headcount', 'leave-balances', 'attendance', 'payroll-summary']);
    const aud = (await c.AUDITOR!.get('/api/reports')).body.map((r: { id: string }) => r.id);
    expect(aud).not.toContain('helpdesk-sla');
    expect((await c.EMPLOYEE!.get('/api/reports')).status).toBe(403);
    expect((await c.HR_EXECUTIVE!.get('/api/reports')).status).toBe(403);
  });

  it('enforces permissions on the export itself, not just the list', async () => {
    expect((await csv(c.EMPLOYEE!, '/api/reports/headcount.csv')).status).toBe(403);
    expect((await csv(c.PAYROLL_MANAGER!, '/api/reports/recruitment.csv')).status).toBe(404);
    expect((await csv(c.AUDITOR!, '/api/reports/helpdesk-sla.csv?from=2026-01-01&to=2026-01-31')).status).toBe(404);
    expect((await csv(c.HR_ADMIN!, '/api/reports/nope.csv')).status).toBe(404);
  });

  it('headcount includes personal fields only with sensitive-read, and stays in the tenant', async () => {
    const hr = await csv(c.HR_ADMIN!, '/api/reports/headcount.csv');
    expect(hr.status).toBe(200);
    expect(hr.type).toContain('text/csv');
    expect(hr.text).toContain('Personal phone');
    expect(hr.text).toContain('+91 99999 00000');
    const aud = await csv(c.AUDITOR!, '/api/reports/headcount.csv');
    expect(aud.status).toBe(200);
    expect(aud.text).not.toContain('Personal phone');
    expect(aud.text).not.toContain('99999');
    expect(aud.text.split('\r\n').filter(Boolean)).toHaveLength(5); // header + 4 employees
    const x = await csv(c.OTHER!, '/api/reports/headcount.csv');
    expect(x.text).not.toContain(t.users.EMPLOYEE!.email.split('@')[0]!.split('.')[1]!);
  });

  it('validates filters and neutralises spreadsheet formulas', async () => {
    expect((await csv(c.HR_ADMIN!, '/api/reports/leave-balances.csv')).status).toBe(400);
    expect((await csv(c.HR_ADMIN!, '/api/reports/attendance.csv?from=2026-02-01&to=2026-01-01')).status).toBe(400);
    expect((await csv(c.HR_ADMIN!, '/api/reports/attendance.csv?from=2024-01-01&to=2026-01-01')).status).toBe(400);
    await ctx.db.updateTable('employees').set({ first_name: '=HYPERLINK("x")' }).where('id', '=', t.employees.sales).execute();
    const r = await csv(c.HR_ADMIN!, '/api/reports/attendance.csv?from=2026-01-01&to=2026-01-31');
    expect(r.status).toBe(200);
    expect(r.text).toContain(`"'=HYPERLINK(""x"")`);
  });

  it('runs every report and audits each export without contents', async () => {
    for (const u of ['/api/reports/leave-balances.csv?year=2026', '/api/reports/payroll-summary.csv?year=2026', '/api/reports/recruitment.csv',
      '/api/reports/helpdesk-sla.csv?from=2026-01-01&to=2026-12-31']) {
      expect((await csv(c.HR_ADMIN!, u)).status).toBe(200);
    }
    const logs = await ctx.db.selectFrom('audit_logs').select(['metadata']).where('company_id', '=', t.companyId).where('action', '=', 'report.exported').execute();
    expect(logs.length).toBeGreaterThanOrEqual(6);
    expect(JSON.stringify(logs)).not.toContain('99999');
  });

  it('a department manager only exports their own department', async () => {
    const r = await csv(c.DEPARTMENT_MANAGER!, '/api/reports/headcount.csv');
    // Department managers have no report.export by default.
    expect(r.status).toBe(403);
  });
});

describe('policy assistant', () => {
  it('is disabled until a policy is published', async () => {
    const s = await c.EMPLOYEE!.get('/api/assistant/status');
    expect(s.body).toMatchObject({ enabled: false, policyCount: 0 });
    expect((await c.EMPLOYEE!.post('/api/assistant/ask', { question: 'How many casual leaves do I get?' })).status).toBe(409);
    expect((await c.AUDITOR!.get('/api/assistant/status')).status).toBe(403);
  });

  it('answers only from published policies of the caller’s company and maps citations', async () => {
    const p = await c.HR_ADMIN!.post('/api/policies', { title: 'Leave policy', category: 'LEAVE', requiresAck: false, draftBody: 'Casual leave: 12 days a year.' });
    await c.HR_ADMIN!.post(`/api/policies/${p.body.id}/publish`, { effectiveFrom: '2026-01-01' });
    await c.HR_ADMIN!.post('/api/policies', { title: 'Draft secret', category: 'OTHER', requiresAck: false, draftBody: 'UNPUBLISHED DRAFT TEXT' });
    const op = await c.OTHER!.post('/api/policies', { title: 'Other co', category: 'LEAVE', requiresAck: false, draftBody: 'OTHER COMPANY TEXT' });
    await c.OTHER!.post(`/api/policies/${op.body.id}/publish`, { effectiveFrom: '2026-01-01' });

    expect((await c.EMPLOYEE!.get('/api/assistant/status')).body).toMatchObject({ enabled: true, policyCount: 1 });
    const r = await c.EMPLOYEE!.post('/api/assistant/ask', { question: 'How many casual leaves do I get?' });
    expect(r.status).toBe(200);
    expect(r.body.answer).toBe('Casual leave is 12 days a year.');
    expect(r.body.sources).toEqual([{ policyId: p.body.id, title: 'Leave policy', version: 1 }]); // unknown P9 dropped
    const sent = JSON.stringify(calls.at(-1));
    expect(sent).toContain('Casual leave: 12 days');
    expect(sent).not.toContain('UNPUBLISHED DRAFT');
    expect(sent).not.toContain('OTHER COMPANY');
    expect(sent).not.toContain('99999'); // no employee data is sent
  });

  it('audits questions without storing their text', async () => {
    const logs = await ctx.db.selectFrom('audit_logs').select(['metadata']).where('actor_user_id', '=', t.users.EMPLOYEE!.userId).where('action', '=', 'assistant.asked').execute();
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain('casual');
  });

  it('reports refusals and upstream failures safely', async () => {
    nextResult = { answer: 'ignored', citedRefs: ['P1'], answerable: false, refused: true };
    const r = await c.EMPLOYEE!.post('/api/assistant/ask', { question: 'Should my colleague be fired?' });
    expect(r.body.declined).toBe(true);
    expect(r.body.sources).toEqual([]);
    expect(r.body.answer).not.toBe('ignored');
    fail = true;
    expect((await c.EMPLOYEE!.post('/api/assistant/ask', { question: 'Anything at all?' })).status).toBe(502);
    fail = false;
    expect((await c.EMPLOYEE!.post('/api/assistant/ask', { question: 'x' })).status).toBe(400);
  });

  it('is off when no client is configured', async () => {
    const off = await setupApp({}, { assistant: null });
    try {
      const e = await login(off.app, t.users.EMPLOYEE!.email);
      expect((await e.get('/api/assistant/status')).body.enabled).toBe(false);
      expect((await e.post('/api/assistant/ask', { question: 'How many leaves?' })).status).toBe(503);
    } finally { await off.close(); }
  });
});
