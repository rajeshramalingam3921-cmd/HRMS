import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClamdScanner, ScannerUnavailableError, parseReply } from '../src/lib/virusScan.js';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

/**
 * A stand-in for clamd that speaks its INSTREAM protocol. It flags any stream containing the EICAR
 * test string. This checks our side of the protocol; it is not a test of ClamAV itself.
 */
const EICAR_MARK = 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE';
const received: string[] = [];
let mode: 'normal' | 'error' | 'silent' = 'normal';
function fakeClamd(): Promise<{ server: Server; port: number }> {
  const server = createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (!buf.subarray(0, 10).equals(Buffer.from('zINSTREAM\0'))) return;
      // Walk the length-prefixed chunks; reply once the zero-length terminator arrives.
      let off = 10;
      const parts: Buffer[] = [];
      while (off + 4 <= buf.length) {
        const len = buf.readUInt32BE(off);
        if (len === 0) {
          const data = Buffer.concat(parts);
          received.push(createHash('sha256').update(data).digest('hex'));
          if (mode === 'silent') return;
          sock.end(mode === 'error' ? 'INSTREAM size limit exceeded. ERROR\0'
            : data.includes(EICAR_MARK) ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
          return;
        }
        if (off + 4 + len > buf.length) return;
        parts.push(buf.subarray(off + 4, off + 4 + len));
        off += 4 + len;
      }
    });
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res({ server, port: (server.address() as { port: number }).port })));
}

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200_000, 0x41), Buffer.from('\n%%EOF\n')]);
const INFECTED = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(`X5O!P%@AP[4\\PZX54(P^)7CC)7}$${EICAR_MARK}!$H+H*`), Buffer.from('\n%%EOF\n')]);

let clamd: { server: Server; port: number };
let ctx: Awaited<ReturnType<typeof setupApp>>;
let dir: string;
let t: Tenant;
let emp: Client;
const upload = (body: Buffer, title: string) => ctx.app.inject({
  method: 'POST', url: `/api/employees/${t.users.EMPLOYEE!.employeeId}/documents?category=ID_PROOF&title=${title}&name=x.pdf`, payload: body,
  headers: { cookie: emp.cookie, 'x-csrf-token': emp.csrf, 'content-type': 'application/pdf' },
});
const storedCount = async () => Number((await ctx.db.selectFrom('stored_files').select((eb) => eb.fn.countAll().as('n'))
  .where('company_id', '=', t.companyId).executeTakeFirstOrThrow()).n);

beforeAll(async () => {
  clamd = await fakeClamd();
  dir = mkdtempSync(join(tmpdir(), 'peopleos-scan-'));
  ctx = await setupApp({ FILE_STORAGE_DIR: dir, CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(clamd.port), CLAMAV_TIMEOUT_MS: '1000' });
  t = await createTenant(ctx.db, 'scan');
  emp = await login(ctx.app, t.users.EMPLOYEE!.email);
});
afterAll(async () => {
  await ctx.close();
  clamd.server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('clamd replies', () => {
  it('parses clean, infected and error answers', () => {
    expect(parseReply('stream: OK\0')).toEqual({ status: 'CLEAN' });
    expect(parseReply('stream: Win.Test.EICAR_HDB-1 FOUND\0')).toEqual({ status: 'INFECTED', signature: 'Win.Test.EICAR_HDB-1' });
    expect(() => parseReply('INSTREAM size limit exceeded. ERROR\0')).toThrow(ScannerUnavailableError);
    expect(() => parseReply('')).toThrow(ScannerUnavailableError);
  });
  it('fails when the scanner cannot be reached', async () => {
    await expect(new ClamdScanner('127.0.0.1', 1, 500).scan(PDF)).rejects.toBeInstanceOf(ScannerUnavailableError);
  });
});

describe('upload scanning', () => {
  it('stores clean files as scanned, streaming the exact bytes in chunks', async () => {
    const r = await upload(PDF, 'Passport');
    expect(r.statusCode).toBe(201);
    expect(received.at(-1)).toBe(createHash('sha256').update(PDF).digest('hex'));
    const list = await emp.get(`/api/employees/${t.users.EMPLOYEE!.employeeId}/documents`);
    expect(list.body.documents[0].file.scanStatus).toBe('CLEAN');
    const audit = await ctx.db.selectFrom('audit_logs').select('metadata').where('action', '=', 'document.uploaded')
      .where('company_id', '=', t.companyId).executeTakeFirstOrThrow();
    expect(audit.metadata).toMatchObject({ scan: 'CLEAN' });
  });

  it('refuses infected files without storing them, and audits the attempt', async () => {
    const before = await storedCount();
    const r = await upload(INFECTED, 'Bad');
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe('FILE_INFECTED');
    expect(await storedCount()).toBe(before);
    const a = await ctx.db.selectFrom('audit_logs').select(['metadata', 'actor_user_id']).where('action', '=', 'file.rejected_by_scanner')
      .where('company_id', '=', t.companyId).executeTakeFirstOrThrow();
    expect(a.metadata).toMatchObject({ signature: 'Eicar-Test-Signature', type: 'application/pdf' });
    expect(a.actor_user_id).toBe(t.users.EMPLOYEE!.userId);
  });

  it('fails closed when the scanner errors or does not answer', async () => {
    const before = await storedCount();
    for (const m of ['error', 'silent'] as const) {
      mode = m;
      const r = await upload(PDF, 'Retry');
      expect(r.statusCode).toBe(503);
      expect(r.json().error.code).toBe('SCANNER_UNAVAILABLE');
    }
    mode = 'normal';
    expect(await storedCount()).toBe(before);
  });
});
