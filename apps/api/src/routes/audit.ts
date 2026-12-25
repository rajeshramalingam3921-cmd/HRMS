import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { paginationQuerySchema, type AuditLogEntry, type Paginated } from '@peopleos/shared';
import { z } from 'zod';
import { requirePermission } from '../auth/plugin.js';
import { parse } from '../lib/validate.js';

const auditQuery = paginationQuerySchema.extend({
  entityType: z.string().max(40).regex(/^[a-z_]+$/).optional(),
  entityId: z.string().max(64).optional(),
});

export async function auditRoutes(app: FastifyInstance) {
  const { db } = app;
  app.get('/api/audit-logs', async (req): Promise<Paginated<AuditLogEntry>> => {
    const auth = requirePermission(req, 'audit.read');
    const q = parse(auditQuery, req.query);
    let base = db.selectFrom('audit_logs as a').where('a.company_id', '=', auth.companyId);
    if (q.entityType) base = base.where('a.entity_type', '=', q.entityType);
    if (q.entityId) base = base.where('a.entity_id', '=', q.entityId);
    const [{ total }, rows] = await Promise.all([
      base.select(sql<number>`count(*)::int`.as('total')).executeTakeFirstOrThrow(),
      base.leftJoin('users as u', 'u.id', 'a.actor_user_id')
        .select(['a.id', 'a.action', 'a.entity_type', 'a.entity_id', 'a.changed_fields', 'a.created_at', 'a.ip', 'u.full_name'])
        .orderBy('a.created_at', 'desc').orderBy('a.id', 'desc')
        .limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
    ]);
    return {
      page: q.page, pageSize: q.pageSize, total,
      items: rows.map((r) => ({
        id: String(r.id), action: r.action, entityType: r.entity_type, entityId: r.entity_id, actorName: r.full_name,
        changedFields: r.changed_fields, createdAt: new Date(r.created_at).toISOString(), ip: r.ip,
      })),
    };
  });
}
