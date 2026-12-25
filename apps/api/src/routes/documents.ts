import type { FastifyInstance, FastifyReply } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { documentArchiveSchema, documentMetaSchema, type EmployeeDocument, type EmployeeDocuments } from '@peopleos/shared';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { findEmployeeInScope } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { LocalFileStorage, loadFile, storeUpload } from '../lib/storage.js';
import { parse } from '../lib/validate.js';
import { scannerFromConfig } from '../lib/virusScan.js';

type Scoped = AuthContext & { companyId: string };
const idParam = z.object({ id: z.uuid() });
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

/**
 * Employee documents and certificate attachments.
 *
 * Uploads are the raw file as the request body (PDF, PNG or JPEG, checked from the bytes) with
 * metadata in the query string. Personal documents are visible to the employee and to people
 * who may see personal details (employee.sensitive.read) within their data scope; only the
 * employee or someone with employee.sensitive.update uploads, and only the latter archives.
 * Every upload, download and archive is audited.
 */
export async function documentRoutes(app: FastifyInstance) {
  const { db, config, encryptor } = app;
  const storage = new LocalFileStorage(config.FILE_STORAGE_DIR);
  const scanner = scannerFromConfig(config);
  const maxBytes = config.MAX_UPLOAD_MB * 1024 * 1024;
  // Scoped to this plugin: only these routes accept raw file bodies.
  app.addContentTypeParser(['application/pdf', 'image/png', 'image/jpeg', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: maxBytes },
    (_req, body, done) => done(null, body));

  async function docAccess(auth: Scoped, employeeId: string) {
    const own = employeeId === auth.employeeId;
    const inScope = own ? true : !!(await findEmployeeInScope(db, auth, employeeId));
    const sensitive = inScope && auth.permissions.has('employee.sensitive.read');
    return {
      view: own || sensitive,
      upload: own || (inScope && auth.permissions.has('employee.sensitive.update')),
      archive: !own && inScope && auth.permissions.has('employee.sensitive.update'),
      inScope,
    };
  }

  function send(reply: FastifyReply, f: { name: string; type: string; data: Buffer }) {
    const ascii = f.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    return reply.header('Content-Type', f.type)
      .header('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`)
      .header('Cache-Control', 'no-store').header('Content-Security-Policy', "default-src 'none'; sandbox").send(f.data);
  }

  // ---------------- Employee documents ----------------
  app.get('/api/employees/:id/documents', async (req): Promise<EmployeeDocuments> => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const a = await docAccess(auth, id);
    if (!a.inScope) throw notFound('Employee not found');
    if (!a.view) throw forbidden();
    const q = parse(z.object({ archived: z.enum(['true', 'false']).default('false') }), req.query);
    let query = db.selectFrom('employee_documents as d').innerJoin('stored_files as f', 'f.id', 'd.file_id')
      .leftJoin('users as u', 'u.id', 'd.uploaded_by').leftJoin('users as x', 'x.id', 'd.archived_by')
      .select(['d.id', 'd.category', 'd.title', 'd.expires_on', 'd.status', 'd.created_at', 'd.archived_at', 'd.archive_reason',
        'f.original_name', 'f.content_type', 'f.size_bytes', 'f.scan_status', 'u.full_name as uploader', 'x.full_name as archiver',
        sql<string>`CASE WHEN d.expires_on IS NULL THEN 'NONE' WHEN d.expires_on < current_date THEN 'EXPIRED' WHEN d.expires_on <= current_date + 30 THEN 'EXPIRING' ELSE 'VALID' END`.as('expiry')])
      .where('d.company_id', '=', auth.companyId).where('d.employee_id', '=', id);
    if (q.archived === 'false') query = query.where('d.status', '=', 'ACTIVE');
    const rows = await query.orderBy('d.status').orderBy('d.created_at', 'desc').execute();
    const documents: EmployeeDocument[] = rows.map((r) => ({
      id: r.id, category: r.category, title: r.title, expiresOn: r.expires_on, expiry: r.expiry as EmployeeDocument['expiry'], status: r.status,
      file: { name: r.original_name, type: r.content_type, size: r.size_bytes, scanStatus: r.scan_status }, uploadedBy: r.uploader, createdAt: iso(r.created_at)!,
      archivedBy: r.archiver, archivedAt: iso(r.archived_at), archiveReason: r.archive_reason,
    }));
    return { documents, canUpload: a.upload, canArchive: a.archive, maxUploadMb: config.MAX_UPLOAD_MB };
  });

  app.post('/api/employees/:id/documents', async (req, reply) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const meta = parse(documentMetaSchema, req.query);
    const a = await docAccess(auth, id);
    if (!a.inScope) throw notFound('Employee not found');
    if (!a.upload) throw forbidden();
    const file = await storeUpload(db, storage, encryptor, { companyId: auth.companyId, userId: auth.user.id, name: meta.name, data: req.body }, { scanner, req });
    const row = await db.insertInto('employee_documents').values({
      company_id: auth.companyId, employee_id: id, file_id: file.id, category: meta.category, title: meta.title, expires_on: meta.expiresOn ?? null,
      uploaded_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'document.uploaded', entityType: 'employee_document', entityId: row.id, metadata: { employeeId: id, category: meta.category, type: file.content_type, size: file.size_bytes, scan: file.scan_status } });
    return reply.code(201).send({ id: row.id });
  });

  async function loadDoc(auth: Scoped, id: string) {
    const d = await db.selectFrom('employee_documents').select(['id', 'employee_id', 'file_id', 'status']).where('company_id', '=', auth.companyId).where('id', '=', id).executeTakeFirst();
    if (!d) throw notFound();
    const a = await docAccess(auth, d.employee_id);
    if (!a.inScope) throw notFound();
    return { d, a };
  }

  app.get('/api/documents/:id/download', async (req, reply) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const { d, a } = await loadDoc(auth, id);
    if (!a.view) throw forbidden();
    const f = await loadFile(db, storage, encryptor, auth.companyId, d.file_id);
    await writeAudit(db, req, { action: 'document.downloaded', entityType: 'employee_document', entityId: id, metadata: { employeeId: d.employee_id } });
    return send(reply, f);
  });

  app.post('/api/documents/:id/archive', async (req) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const { reason } = parse(documentArchiveSchema, req.body);
    const { d, a } = await loadDoc(auth, id);
    if (!a.archive) throw forbidden();
    if (d.status === 'ARCHIVED') throw conflict('This document is already archived.');
    await db.updateTable('employee_documents').set({ status: 'ARCHIVED', archived_by: auth.user.id, archived_at: new Date(), archive_reason: reason }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'document.archived', entityType: 'employee_document', entityId: id, metadata: { employeeId: d.employee_id } });
    return { ok: true };
  });

  // ---------------- Certificate attachments ----------------
  async function certAccess(auth: Scoped, id: string) {
    const k = await db.selectFrom('certifications').select(['employee_id', 'status', 'file_id']).where('company_id', '=', auth.companyId).where('id', '=', id).executeTakeFirst();
    if (!k) throw notFound();
    const own = k.employee_id === auth.employeeId;
    const manage = auth.permissions.has('learning.manage');
    const view = own || manage || (auth.permissions.has('learning.read') && !!(await findEmployeeInScope(db, auth, k.employee_id)));
    if (!view) throw notFound();
    return { k, own, edit: own ? auth.permissions.has('learning.self') : manage };
  }

  /** Attaching (or replacing) a certificate file sends the certification back for verification. */
  app.post('/api/learning/certifications/:id/attachment', async (req, reply) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const { name } = parse(z.object({ name: z.string().max(255).optional() }), req.query);
    const { k, edit } = await certAccess(auth, id);
    if (!edit) throw forbidden();
    const file = await storeUpload(db, storage, encryptor, { companyId: auth.companyId, userId: auth.user.id, name, data: req.body }, { scanner, req });
    await db.updateTable('certifications').set({ file_id: file.id, status: 'PENDING', verified_by: null, verified_at: null, review_note: null }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'certification.attachment_added', entityType: 'certification', entityId: id, metadata: { employeeId: k.employee_id, replaced: !!k.file_id, scan: file.scan_status } });
    return reply.code(201).send({ ok: true });
  });

  app.get('/api/learning/certifications/:id/attachment', async (req, reply) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const { k } = await certAccess(auth, id);
    if (!k.file_id) throw notFound('No file attached');
    const f = await loadFile(db, storage, encryptor, auth.companyId, k.file_id);
    await writeAudit(db, req, { action: 'certification.attachment_downloaded', entityType: 'certification', entityId: id, metadata: { employeeId: k.employee_id } });
    return send(reply, f);
  });
}
