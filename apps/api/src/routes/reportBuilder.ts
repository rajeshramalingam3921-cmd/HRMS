import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  REPORT_FORMATS, reportBuilderDefinitionSchema, savedReportSchema,
  type ReportBuilderDefinition, type ReportFormat, type ReportResult, type ReportSourceInfo, type SavedReport,
} from '@peopleos/shared';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { MAX_PDF_COLUMNS, MAX_PDF_ROWS, toCsv, toPdf, toXlsx, type ExportTable } from '../lib/exporters.js';
import { MAX_EXPORT_ROWS, runReport, SOURCES, sourceAllowed, sourcesFor } from '../lib/reportBuilder.js';
import { parse } from '../lib/validate.js';

type Scoped = AuthContext & { companyId: string };
const idParam = z.object({ id: z.uuid() });
const formatQuery = z.object({ format: z.enum(REPORT_FORMATS).default('csv') });
const MIME: Record<ReportFormat, string> = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};
const PREVIEW_ROWS = 100;

export async function reportBuilderRoutes(app: FastifyInstance) {
  const { db } = app;

  const describeFilters = async (auth: Scoped, def: ReportBuilderDefinition) => {
    const f = def.filters ?? {};
    const src = SOURCES.find((s) => s.id === def.source)!;
    const notes: string[] = [];
    if (f.departmentId) notes.push(`Department: ${(await db.selectFrom('departments').select('name').where('id', '=', f.departmentId).where('company_id', '=', auth.companyId).executeTakeFirst())?.name ?? '—'}`);
    if (f.branchId) notes.push(`Branch: ${(await db.selectFrom('branches').select('name').where('id', '=', f.branchId).where('company_id', '=', auth.companyId).executeTakeFirst())?.name ?? '—'}`);
    if (f.employeeStatus?.length) notes.push(`Employee status: ${f.employeeStatus.join(', ').toLowerCase().replace(/_/g, ' ')}`);
    if (f.employmentType) notes.push(`Employment type: ${f.employmentType.toLowerCase().replace(/_/g, ' ')}`);
    if (f.status) notes.push(`Status: ${src.statuses.find((s) => s.value === f.status)?.label ?? f.status}`);
    if (f.from || f.to) notes.push(`${src.dateLabel}: ${f.from ?? 'any'} to ${f.to ?? 'any'}`);
    if (def.groupBy) notes.push(`Grouped by ${src.columns.find((c) => c.key === def.groupBy)?.label.toLowerCase()}`);
    return notes;
  };

  async function exportReport(req: Parameters<typeof requirePermission>[0], reply: FastifyReply, auth: Scoped, def: ReportBuilderDefinition, title: string, format: ReportFormat, savedId?: string) {
    const res = await runReport(db, auth, def, MAX_EXPORT_ROWS);
    if (!res) throw notFound('Report not found');
    if (res.truncated) throw badRequest(`This report has more than ${MAX_EXPORT_ROWS.toLocaleString('en-IN')} rows. Add filters or group it.`);
    if (format === 'pdf' && res.columns.length > MAX_PDF_COLUMNS) throw badRequest(`PDF fits up to ${MAX_PDF_COLUMNS} columns. Remove some columns or use Excel.`, { columns: 'Too many for PDF' });
    if (format === 'pdf' && res.rows.length > MAX_PDF_ROWS) throw badRequest(`PDF is limited to ${MAX_PDF_ROWS.toLocaleString('en-IN')} rows. Use Excel or CSV, or add filters.`);
    const tz = (await db.selectFrom('companies').select('timezone').where('id', '=', auth.companyId).executeTakeFirstOrThrow()).timezone;
    const table: ExportTable = { title, notes: await describeFilters(auth, def), generatedAt: new Date(), timezone: tz, columns: res.columns, rows: res.rows };
    const body = format === 'csv' ? toCsv(table) : format === 'xlsx' ? await toXlsx(table) : await toPdf(table);
    // Audit what was exported (source, columns, filters, size), never the contents.
    await writeAudit(db, req, {
      action: 'report.builder_exported', entityType: savedId ? 'report_definition' : 'report', entityId: savedId ?? def.source,
      metadata: { source: def.source, columns: res.columns.map((c) => c.key), omitted: res.omitted, filters: def.filters, groupBy: def.groupBy ?? null, format, rows: res.rows.length },
    });
    const file = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'report'}-${new Date().toISOString().slice(0, 10)}.${format}`;
    return reply.header('Content-Type', MIME[format]).header('Content-Disposition', `attachment; filename="${file}"`)
      .header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff').send(body);
  }

  app.get('/api/report-builder/sources', async (req): Promise<ReportSourceInfo[]> => {
    const auth = requirePermission(req, 'report.export');
    return sourcesFor(auth);
  });

  app.post('/api/report-builder/preview', async (req): Promise<ReportResult> => {
    const auth = requirePermission(req, 'report.export');
    const def = parse(reportBuilderDefinitionSchema, req.body);
    const res = await runReport(db, auth, def, PREVIEW_ROWS);
    if (!res) throw notFound('Report not found');
    const { source: _s, ...out } = res;
    return out;
  });

  // Ad-hoc export: the definition travels as JSON in the query string so the browser can download with a plain GET.
  app.get('/api/report-builder/export', async (req, reply) => {
    const auth = requirePermission(req, 'report.export');
    const q = parse(formatQuery.extend({ def: z.string().max(4000) }), req.query);
    let raw: unknown;
    try { raw = JSON.parse(q.def); } catch { throw badRequest('Invalid report definition.'); }
    const def = parse(reportBuilderDefinitionSchema, raw);
    const src = SOURCES.find((s) => s.id === def.source)!;
    return exportReport(req, reply, auth, def, src.label, q.format);
  });

  // ---------------- Saved definitions ----------------
  const savedVisible = (auth: Scoped) => db.selectFrom('report_definitions as r').leftJoin('users as u', 'u.id', 'r.created_by')
    .select(['r.id', 'r.name', 'r.shared', 'r.definition', 'r.created_by', 'r.updated_at', 'r.source', 'u.full_name'])
    .where('r.company_id', '=', auth.companyId)
    .where((eb) => eb.or([eb('r.created_by', '=', auth.user.id), eb('r.shared', '=', true)]));
  const allowedSources = (auth: Scoped) => SOURCES.filter((s) => sourceAllowed(auth, s)).map((s) => s.id);

  app.get('/api/report-builder/saved', async (req): Promise<SavedReport[]> => {
    const auth = requirePermission(req, 'report.export');
    const ok = allowedSources(auth);
    if (!ok.length) return [];
    const rows = await savedVisible(auth).where('r.source', 'in', ok).orderBy('r.name').execute();
    return rows.map((r) => ({ id: r.id, name: r.name, shared: r.shared, definition: r.definition, createdBy: r.full_name, mine: r.created_by === auth.user.id, updatedAt: new Date(r.updated_at).toISOString() }));
  });

  const checkSource = (auth: Scoped, def: ReportBuilderDefinition) => {
    const src = SOURCES.find((s) => s.id === def.source);
    if (!src || !sourceAllowed(auth, src)) throw badRequest('You cannot build reports from that data.', { 'definition.source': 'Not available' });
    const unknown = def.columns.filter((k) => !src.columns.some((c) => c.key === k));
    if (unknown.length) throw badRequest(`Unknown column: ${unknown.join(', ')}`, { 'definition.columns': 'Unknown column' });
  };

  app.post('/api/report-builder/saved', async (req, reply) => {
    const auth = requirePermission(req, 'report.export');
    const b = parse(savedReportSchema, req.body);
    checkSource(auth, b.definition);
    const row = await db.insertInto('report_definitions').values({
      company_id: auth.companyId, name: b.name, source: b.definition.source, definition: JSON.stringify(b.definition), shared: b.shared, created_by: auth.user.id,
    }).onConflict((oc) => oc.columns(['company_id', 'created_by', 'name']).doNothing()).returning('id').executeTakeFirst();
    if (!row) throw conflict('You already have a saved report with this name.', { name: 'Already used' });
    await writeAudit(db, req, { action: 'report_definition.created', entityType: 'report_definition', entityId: row.id, metadata: { source: b.definition.source, shared: b.shared } });
    return reply.code(201).send({ id: row.id });
  });

  const ownSaved = async (auth: Scoped, id: string) => {
    const r = await db.selectFrom('report_definitions').select(['id', 'created_by', 'shared']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!r || (r.created_by !== auth.user.id && !r.shared)) throw notFound('Report not found');
    if (r.created_by !== auth.user.id) throw forbidden('Only the person who saved this report can change it. Save a copy instead.');
    return r;
  };

  app.put('/api/report-builder/saved/:id', async (req) => {
    const auth = requirePermission(req, 'report.export');
    const { id } = parse(idParam, req.params);
    const b = parse(savedReportSchema, req.body);
    await ownSaved(auth, id);
    checkSource(auth, b.definition);
    try {
      await db.updateTable('report_definitions').set({ name: b.name, source: b.definition.source, definition: JSON.stringify(b.definition), shared: b.shared })
        .where('id', '=', id).execute();
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('You already have a saved report with this name.', { name: 'Already used' });
      throw e;
    }
    await writeAudit(db, req, { action: 'report_definition.updated', entityType: 'report_definition', entityId: id, metadata: { shared: b.shared } });
    return { ok: true };
  });

  app.delete('/api/report-builder/saved/:id', async (req) => {
    const auth = requirePermission(req, 'report.export');
    const { id } = parse(idParam, req.params);
    await ownSaved(auth, id);
    await db.deleteFrom('report_definitions').where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'report_definition.deleted', entityType: 'report_definition', entityId: id });
    return { ok: true };
  });

  app.get('/api/report-builder/saved/:id/export', async (req, reply) => {
    const auth = requirePermission(req, 'report.export');
    const { id } = parse(idParam, req.params);
    const { format } = parse(formatQuery, req.query);
    const r = await savedVisible(auth).where('r.id', '=', id).executeTakeFirst();
    if (!r) throw notFound('Report not found');
    return exportReport(req, reply, auth, r.definition, r.name, format, r.id);
  });
}
