import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { safeFileName, sniffType } from '../src/lib/storage.js';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n% test document\n'), Buffer.alloc(200, 0x20), Buffer.from('\n%%EOF\n')]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

describe('file type checks (pure)', () => {
  it('identifies files by content, not by name', () => {
    expect(sniffType(PDF)).toBe('application/pdf');
    expect(sniffType(PNG)).toBe('image/png');
    expect(sniffType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg');
    expect(sniffType(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
    expect(sniffType(Buffer.from('MZ\x90\x00'))).toBeNull();
  });
  it('makes safe display names with the real extension', () => {
    expect(safeFileName('../../etc/passwd', 'application/pdf')).toBe('passwd.pdf');
    expect(safeFileName('C:\\Users\\me\\Aadhaar card.exe', 'image/png')).toBe('Aadhaar card.png');
    expect(safeFileName('"; rm -rf /<>.pdf', 'application/pdf')).toBe('__.pdf');
    expect(safeFileName('Form 16 "2025".PDF', 'application/pdf')).toBe('Form 16 _2025_.pdf');
    expect(safeFileName(undefined, 'image/jpeg')).toBe('document.jpg');
  });
});

let ctx: Awaited<ReturnType<typeof setupApp>>;
let dir: string;
let t: Tenant;
let other: Tenant;
let emp: Client;
let hrAdmin: Client;
let hrExec: Client;
let lead: Client;
let recruiter: Client;
let docId: string;

const upload = (c: Client, url: string, body: Buffer, type = 'application/pdf') =>
  ctx.app.inject({ method: 'POST', url, payload: body, headers: { cookie: c.cookie, 'x-csrf-token': c.csrf, 'content-type': type } });
const download = (c: Client, url: string) => ctx.app.inject({ method: 'GET', url, headers: { cookie: c.cookie } });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'peopleos-files-'));
  ctx = await setupApp({ FILE_STORAGE_DIR: dir, MAX_UPLOAD_MB: '1' });
  t = await createTenant(ctx.db, 'doc');
  other = await createTenant(ctx.db, 'docB');
  emp = await login(ctx.app, t.users.EMPLOYEE!.email);
  hrAdmin = await login(ctx.app, t.users.HR_ADMIN!.email);
  hrExec = await login(ctx.app, t.users.HR_EXECUTIVE!.email);
  lead = await login(ctx.app, t.users.TEAM_LEADER!.email);
  recruiter = await login(ctx.app, t.users.RECRUITER!.email);
});
afterAll(async () => { await ctx.close(); rmSync(dir, { recursive: true, force: true }); });

describe('employee documents', () => {
  it('accepts only real PDF, PNG or JPEG files within the size limit', async () => {
    const base = `/api/employees/${t.employees.dev}/documents?category=ID_PROOF&title=PAN%20card&name=pan.pdf`;
    expect((await upload(emp, base, Buffer.from('MZ\x90\x00binary'))).statusCode).toBe(415);
    expect((await upload(emp, base, Buffer.from('<html>hi</html>'), 'application/pdf')).statusCode).toBe(415);
    expect((await upload(emp, base, Buffer.alloc(0))).statusCode).toBe(400);
    expect((await upload(emp, base, Buffer.concat([PDF, Buffer.alloc(1_100_000)]))).statusCode).toBe(413);
    expect((await upload(emp, `/api/employees/${t.employees.dev}/documents?category=NOPE&title=x`, PDF)).statusCode).toBe(400);
    const r = await upload(emp, `${base}&expiresOn=2030-01-31`, PDF);
    expect(r.statusCode).toBe(201);
    docId = r.json().id;
    // Without the CSRF header the upload is refused.
    expect((await ctx.app.inject({ method: 'POST', url: base, payload: PDF, headers: { cookie: emp.cookie, 'content-type': 'application/pdf' } })).statusCode).toBe(403);
  });

  it('stores files encrypted under random names', async () => {
    const shards = readdirSync(dir);
    const files = shards.flatMap((s) => readdirSync(join(dir, s)).map((f) => join(dir, s, f)));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/[a-f0-9]{48}$/);
    expect(readFileSync(files[0]!).includes(Buffer.from('%PDF'))).toBe(false);
  });

  it('shows documents to the employee and to HR with personal-data access only', async () => {
    const own = (await emp.get(`/api/employees/${t.employees.dev}/documents`)).body;
    expect(own.documents).toHaveLength(1);
    expect(own.documents[0]).toMatchObject({ category: 'ID_PROOF', title: 'PAN card', expiresOn: '2030-01-31', expiry: 'VALID', file: { name: 'pan.pdf', type: 'application/pdf' } });
    expect(own).toMatchObject({ canUpload: true, canArchive: false, maxUploadMb: 1 });
    expect((await hrAdmin.get(`/api/employees/${t.employees.dev}/documents`)).body.canArchive).toBe(true);
    expect((await lead.get(`/api/employees/${t.employees.dev}/documents`)).status).toBe(403); // managers do not see personal documents
    expect((await emp.get(`/api/employees/${t.employees.lead}/documents`)).status).toBe(404);
    const otherHr = await login(ctx.app, other.users.HR_ADMIN!.email);
    expect((await otherHr.get(`/api/employees/${t.employees.dev}/documents`)).status).toBe(404);
    expect((await download(otherHr, `/api/documents/${docId}/download`)).statusCode).toBe(404);
    expect((await download(lead, `/api/documents/${docId}/download`)).statusCode).toBe(403);
    expect((await upload(lead, `/api/employees/${t.employees.dev}/documents?category=OTHER&title=x`, PDF)).statusCode).toBe(403);
  });

  it('downloads the original bytes as an attachment and audits it', async () => {
    const r = await download(hrExec, `/api/documents/${docId}/download`);
    expect(r.statusCode).toBe(200);
    expect(r.rawPayload.equals(PDF)).toBe(true);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.headers['content-disposition']).toBe(`attachment; filename="pan.pdf"; filename*=UTF-8''pan.pdf`);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    const audit = await ctx.db.selectFrom('audit_logs').select(['action', 'metadata']).where('entity_id', '=', docId).execute();
    expect(audit.map((a) => a.action).sort()).toEqual(['document.downloaded', 'document.uploaded']);
    expect(JSON.stringify(audit)).not.toMatch(/PAN|pan\.pdf/);
  });

  it('refuses a file whose stored bytes do not match their checksum', async () => {
    const f = await ctx.db.selectFrom('employee_documents').select('file_id').where('id', '=', docId).executeTakeFirstOrThrow();
    const real = await ctx.db.selectFrom('stored_files').select('sha256').where('id', '=', f.file_id).executeTakeFirstOrThrow();
    await ctx.db.updateTable('stored_files').set({ sha256: '0'.repeat(64) }).where('id', '=', f.file_id).execute();
    expect((await download(emp, `/api/documents/${docId}/download`)).statusCode).toBe(500);
    await ctx.db.updateTable('stored_files').set({ sha256: real.sha256 }).where('id', '=', f.file_id).execute();
  });

  it('archives instead of deleting, by HR only, with a reason', async () => {
    expect((await emp.post(`/api/documents/${docId}/archive`, { reason: 'old' })).status).toBe(403);
    expect((await hrExec.post(`/api/documents/${docId}/archive`, { reason: 'old' })).status).toBe(403); // no employee.sensitive.update
    expect((await hrAdmin.post(`/api/documents/${docId}/archive`, {})).status).toBe(400);
    expect((await hrAdmin.post(`/api/documents/${docId}/archive`, { reason: 'Replaced by a newer copy' })).status).toBe(200);
    expect((await hrAdmin.post(`/api/documents/${docId}/archive`, { reason: 'again' })).status).toBe(409);
    expect((await emp.get(`/api/employees/${t.employees.dev}/documents`)).body.documents).toHaveLength(0);
    const all = (await emp.get(`/api/employees/${t.employees.dev}/documents?archived=true`)).body.documents;
    expect(all[0]).toMatchObject({ status: 'ARCHIVED', archiveReason: 'Replaced by a newer copy' });
    await expect(sql`DELETE FROM employee_documents WHERE id = ${docId}`.execute(ctx.db)).rejects.toThrow(/never deleted/);
    await expect(sql`UPDATE employee_documents SET status = 'ACTIVE' WHERE id = ${docId}`.execute(ctx.db)).rejects.toThrow(/archived document/);
  });
});

describe('certificate attachments', () => {
  it('lets the owner attach a file, resets verification, and limits who can read it', async () => {
    const c = await emp.post('/api/learning/certifications', { name: 'Cloud basics', issuer: 'Test issuer', issuedOn: '2025-01-10' });
    expect(c.status).toBe(201);
    expect((await hrAdmin.post(`/api/learning/certifications/${c.body.id}/review`, { decision: 'VERIFIED' })).status).toBe(200);
    expect((await upload(hrExec, `/api/learning/certifications/${c.body.id}/attachment?name=cert.png`, PNG, 'image/png')).statusCode).toBe(201); // learning.manage may attach
    expect((await upload(emp, `/api/learning/certifications/${c.body.id}/attachment?name=cert.png`, PNG, 'image/png')).statusCode).toBe(201);
    const mine = (await emp.get('/api/learning/certifications')).body.find((x: any) => x.id === c.body.id);
    expect(mine).toMatchObject({ status: 'PENDING', attachment: { name: 'cert.png', size: PNG.length } });
    for (const who of [emp, hrAdmin, lead]) expect((await download(who, `/api/learning/certifications/${c.body.id}/attachment`)).statusCode).toBe(200);
    expect((await download(recruiter, `/api/learning/certifications/${c.body.id}/attachment`)).statusCode).toBe(404);
    expect((await upload(lead, `/api/learning/certifications/${c.body.id}/attachment`, PNG, 'image/png')).statusCode).toBe(403);
  });
});
