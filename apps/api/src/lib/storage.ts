/**
 * File storage. Uploaded bytes are type-checked from their content (never from the name or the
 * declared type), encrypted with the data key, and written under a random name to a directory
 * outside the web root. Metadata lives in stored_files. Nothing is ever served from the disk
 * path directly: downloads go through an authorised, audited route.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import type { Encryptor } from './crypto.js';
import { writeAudit } from './audit.js';
import { AppError } from './errors.js';
import { ScannerUnavailableError, type VirusScanner } from './virusScan.js';

export interface FileStorage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Permanently deletes the stored bytes. Missing files are ignored. */
  remove(key: string): Promise<void>;
}

export class LocalFileStorage implements FileStorage {
  private readonly root: string;
  constructor(dir: string) { this.root = resolve(dir); }
  private path(key: string) {
    if (!/^[a-f0-9]{48}$/.test(key)) throw new Error('Invalid storage key');
    return join(this.root, key.slice(0, 2), key);
  }
  async put(key: string, data: Buffer) {
    const p = this.path(key);
    await mkdir(join(this.root, key.slice(0, 2)), { recursive: true, mode: 0o700 });
    await writeFile(p, data, { flag: 'wx', mode: 0o600 });
  }
  async get(key: string) { return readFile(this.path(key)); }
  async remove(key: string) {
    await unlink(this.path(key)).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'ENOENT') throw err; });
  }
}

export const ALLOWED_TYPES = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' } as const;
export type AllowedType = keyof typeof ALLOWED_TYPES;

/** Identifies PDF, PNG and JPEG by their leading bytes. Anything else is refused. */
export function sniffType(buf: Buffer): AllowedType | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  return null;
}

/** A display name safe for headers and file systems, with the extension matching the real type. */
export function safeFileName(name: string | undefined, type: AllowedType): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  const stem = base.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^\p{L}\p{N} ._()-]/gu, '_').replace(/\s+/g, ' ').trim().slice(0, 100) || 'document';
  return `${stem}.${ALLOWED_TYPES[type]}`;
}

/**
 * Validates, optionally virus-scans, encrypts and stores an upload. With a scanner configured,
 * an infected file is refused (and the attempt audited, without the file) and an unreachable
 * scanner refuses the upload; without one the file is stored as NOT_SCANNED.
 */
export async function storeUpload(db: Kysely<Database>, storage: FileStorage, enc: Encryptor,
  f: { companyId: string; userId: string; name: string | undefined; data: unknown },
  scan?: { scanner: VirusScanner | null; req: FastifyRequest | null }) {
  if (!Buffer.isBuffer(f.data) || f.data.length === 0) throw new AppError(400, 'NO_FILE', 'Choose a file to upload.');
  const type = sniffType(f.data);
  if (!type) throw new AppError(415, 'UNSUPPORTED_FILE', 'Only PDF, PNG and JPEG files can be uploaded.');
  let scanStatus: 'CLEAN' | 'NOT_SCANNED' = 'NOT_SCANNED';
  if (scan?.scanner) {
    let result;
    try {
      result = await scan.scanner.scan(f.data);
    } catch (err) {
      if (err instanceof ScannerUnavailableError) {
        scan.req?.log.error({ err: err.message }, 'virus scanner unavailable; upload refused');
        throw new AppError(503, 'SCANNER_UNAVAILABLE', 'Uploads are paused because the virus scanner cannot be reached. Please try again later.');
      }
      throw err;
    }
    if (result.status === 'INFECTED') {
      await writeAudit(db as never, scan.req, { action: 'file.rejected_by_scanner', entityType: 'stored_file', companyId: f.companyId, metadata: { signature: result.signature, type, size: f.data.length } });
      throw new AppError(422, 'FILE_INFECTED', 'This file was rejected by the virus scanner and was not saved.');
    }
    scanStatus = 'CLEAN';
  }
  const key = randomBytes(24).toString('hex');
  await storage.put(key, enc.encryptBytes(f.data));
  const row = await db.insertInto('stored_files').values({
    company_id: f.companyId, storage_key: key, original_name: safeFileName(f.name, type), content_type: type, size_bytes: f.data.length,
    sha256: createHash('sha256').update(f.data).digest('hex'), uploaded_by: f.userId,
    scan_status: scanStatus, scanned_at: scanStatus === 'CLEAN' ? new Date() : null,
  }).returning(['id', 'original_name', 'content_type', 'size_bytes', 'scan_status']).executeTakeFirstOrThrow();
  return row;
}

export async function loadFile(db: Kysely<Database>, storage: FileStorage, enc: Encryptor, companyId: string, fileId: string) {
  const f = await db.selectFrom('stored_files').selectAll().where('company_id', '=', companyId).where('id', '=', fileId).executeTakeFirstOrThrow();
  if (f.removed_at) throw new AppError(410, 'FILE_REMOVED', 'This file was permanently removed when the person\'s personal data was anonymised.');
  const data = enc.decryptBytes(await storage.get(f.storage_key));
  if (createHash('sha256').update(data).digest('hex') !== f.sha256) throw new AppError(500, 'FILE_INTEGRITY', 'The stored file failed its integrity check.');
  return { name: f.original_name, type: f.content_type, data };
}
