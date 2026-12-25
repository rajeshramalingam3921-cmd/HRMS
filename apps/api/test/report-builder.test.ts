import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;
let hr: Client, payroll: Client, emp: Client;

const raw = (c: Client, method: 'GET' | 'DELETE', url: string) =>
  ctx.app.inject({ method, url, headers: { cookie: c.cookie, 'x-csrf-token': c.csrf } });
const exportUrl = (def: unknown, format: string) => `/api/report-builder/export?format=${format}&def=${encodeURIComponent(JSON.stringify(def))}`;

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'rb');
  await createTenant(ctx.db, 'rbB'); // another company's employees must never appear
  hr = await login(ctx.app, t.users.HR_ADMIN!.email);
  payroll = await login(ctx.app, t.users.PAYROLL_MANAGER!.email);
  emp = await login(ctx.app, t.users.EMPLOYEE!.email);
  await ctx.db.updateTable('employees').set({ personal_email: 'private@example.com', city: '=HYPERLINK("http://x")' }).where('id', '=', t.employees.dev).execute();
});
afterAll(async () => ctx.close());

describe('report builder', () => {
  it('offers sources and columns by permission', async () => {
    expect((await emp.get('/api/report-builder/sources')).status).toBe(403);
    const hs = (await hr.get('/api/report-builder/sources')).body;
    expect(hs.map((s: any) => s.id)).toEqual(['employees', 'leave', 'training']);
    expect(hs[0].columns.map((c: any) => c.key)).toEqual(expect.arrayContaining(['personal_email', 'annual_ctc']));
    const ps = (await payroll.get('/api/report-builder/sources')).body;
    expect(ps.map((s: any) => s.id)).toEqual(['employees', 'leave']);
    const pe = ps[0].columns.map((c: any) => c.key);
    expect(pe).toContain('annual_ctc');
    expect(pe).not.toContain('personal_email');
    expect(ps[1].columns.map((c: any) => c.key)).not.toContain('reason');
  });

  it('previews within the tenant and leaves out columns the caller may not see', async () => {
    const def = { source: 'employees', columns: ['employee_code', 'employee_name', 'personal_email'], sortBy: 'employee_code' };
    const h = (await hr.post('/api/report-builder/preview', def)).body;
    const count = (await ctx.db.selectFrom('employees').select((eb) => eb.fn.countAll<string>().as('n')).where('company_id', '=', t.companyId).executeTakeFirstOrThrow()).n;
    expect(h.rows.length).toBe(Number(count));
    expect(h.rows.some((r: any[]) => r[2] === 'private@example.com')).toBe(true);
    const p = (await payroll.post('/api/report-builder/preview', def)).body;
    expect(p.columns.map((c: any) => c.key)).toEqual(['employee_code', 'employee_name']);
    expect(p.omitted).toEqual(['Personal email']);
    expect(JSON.stringify(p)).not.toContain('private@example.com');
    expect((await payroll.post('/api/report-builder/preview', { source: 'employees', columns: ['personal_email'] })).status).toBe(400);
    expect((await payroll.post('/api/report-builder/preview', { source: 'training', columns: ['course'] })).status).toBe(404);
  });

  it('rejects unknown columns and anything that is not a column key', async () => {
    expect((await hr.post('/api/report-builder/preview', { source: 'employees', columns: ['salary'] })).status).toBe(400);
    expect((await hr.post('/api/report-builder/preview', { source: 'employees', columns: ['e.id; DROP TABLE users'] })).status).toBe(400);
    expect((await hr.post('/api/report-builder/preview', { source: 'employees', columns: ['employee_code'], sortBy: '1 desc' })).status).toBe(400);
    expect((await hr.post('/api/report-builder/preview', { source: 'leave', columns: ['employee_code'], filters: { status: 'NOPE' } })).status).toBe(400);
    expect((await hr.post('/api/report-builder/preview', { source: 'employees', columns: ['employee_code'], groupBy: 'employee_code' })).status).toBe(400);
  });

  it('groups with counts', async () => {
    const r = (await hr.post('/api/report-builder/preview', { source: 'employees', columns: ['department', 'tenure_years'], groupBy: 'department' })).body;
    expect(r.columns.map((c: any) => c.key)).toEqual(['department', 'count', 'avg_tenure_years']);
    const total = r.rows.reduce((a: number, x: any[]) => a + x[1], 0);
    expect(total).toBe((await hr.post('/api/report-builder/preview', { source: 'employees', columns: ['employee_code'] })).body.rows.length);
  });

  it('exports CSV, Excel and PDF, audited without contents', async () => {
    const def = { source: 'employees', columns: ['employee_code', 'employee_name', 'city', 'date_of_joining', 'annual_ctc'] };
    const csv = await raw(hr, 'GET', exportUrl(def, 'csv'));
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv.body).toContain('Annual CTC (INR)');
    const x = await raw(hr, 'GET', exportUrl(def, 'xlsx'));
    expect(x.statusCode).toBe(200);
    expect(x.rawPayload.subarray(0, 2).toString()).toBe('PK');
    // Formula-looking text is stored as an inline string; the workbook contains no formulas at all.
    const sheet = strFromU8(unzipSync(new Uint8Array(x.rawPayload))['xl/worksheets/sheet1.xml']!);
    expect(sheet).toContain('t="inlineStr"');
    expect(sheet).toContain('=HYPERLINK(&quot;http://x&quot;)');
    expect(sheet).not.toMatch(/<f[ >]/);
    const pdf = await raw(hr, 'GET', exportUrl(def, 'pdf'));
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.headers['cache-control']).toBe('no-store');
    const audits = await ctx.db.selectFrom('audit_logs').select('metadata').where('company_id', '=', t.companyId).where('action', '=', 'report.builder_exported').execute();
    expect(audits.length).toBe(3);
    expect(JSON.stringify(audits)).not.toContain('HYPERLINK');
    expect((await raw(emp, 'GET', exportUrl(def, 'csv'))).statusCode).toBe(403);
    // Names in Indian scripts are printed with an embedded Noto font, not replaced.
    await ctx.db.updateTable('employees').set({ first_name: 'செல்வி' }).where('id', '=', t.employees.sales).execute();
    const tamil = await raw(hr, 'GET', exportUrl({ source: 'employees', columns: ['employee_name'] }, 'pdf'));
    expect(tamil.rawPayload.includes(Buffer.from('NotoSansTamil'))).toBe(true);
    const tooWide = { source: 'employees', columns: ['employee_code', 'employee_name', 'work_email', 'department', 'branch', 'designation', 'manager', 'employment_type', 'status', 'date_of_joining', 'probation_end_date', 'exit_date', 'tenure_years', 'gender', 'city'] };
    expect((await raw(hr, 'GET', exportUrl(tooWide, 'pdf'))).statusCode).toBe(400);
  });

  it('saves private and shared definitions; others run shared ones with their own permissions', async () => {
    const def = { source: 'employees', columns: ['employee_code', 'personal_email', 'annual_ctc'] };
    const priv = await hr.post('/api/report-builder/saved', { name: 'Private list', definition: def });
    expect(priv.status).toBe(201);
    expect((await hr.post('/api/report-builder/saved', { name: 'Private list', definition: def })).status).toBe(409);
    const shared = await hr.post('/api/report-builder/saved', { name: 'Shared list', shared: true, definition: def });
    const seen = (await payroll.get('/api/report-builder/saved')).body;
    expect(seen.map((s: any) => s.name)).toEqual(['Shared list']);
    expect(seen[0].mine).toBe(false);
    expect((await raw(payroll, 'GET', `/api/report-builder/saved/${priv.body.id}/export?format=csv`)).statusCode).toBe(404);
    const out = await raw(payroll, 'GET', `/api/report-builder/saved/${shared.body.id}/export?format=csv`);
    expect(out.statusCode).toBe(200);
    expect(out.body).not.toContain('private@example.com');
    expect(out.body.split('\r\n')[0]).toBe('﻿Employee ID,Annual CTC (INR)');
    expect((await payroll.put(`/api/report-builder/saved/${shared.body.id}`, { name: 'Mine now', definition: def })).status).toBe(403);
    expect((await raw(payroll, 'DELETE', `/api/report-builder/saved/${shared.body.id}`)).statusCode).toBe(403);
    expect((await hr.put(`/api/report-builder/saved/${shared.body.id}`, { name: 'Shared list', shared: false, definition: def })).status).toBe(200);
    expect((await payroll.get('/api/report-builder/saved')).body).toEqual([]);
    expect((await raw(hr, 'DELETE', `/api/report-builder/saved/${priv.body.id}`)).statusCode).toBe(200);
  });
});
