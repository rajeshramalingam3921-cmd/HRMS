import type { FastifyRequest } from 'fastify';
import type { DB } from '../db/index.js';

export interface AuditInput {
  action: string;
  entityType: string;
  entityId?: string | null;
  companyId?: string | null;
  actorUserId?: string | null;
  /** Field names only. Values of sensitive fields are never written to the audit log. */
  changedFields?: string[];
  metadata?: Record<string, unknown>;
}

export async function writeAudit(db: DB, req: FastifyRequest | null, input: AuditInput): Promise<void> {
  await db
    .insertInto('audit_logs')
    .values({
      action: input.action,
      entity_type: input.entityType,
      entity_id: input.entityId ?? null,
      company_id: input.companyId ?? req?.auth?.companyId ?? null,
      actor_user_id: input.actorUserId ?? req?.auth?.user.id ?? null,
      changed_fields: input.changedFields ?? [],
      metadata: JSON.stringify(input.metadata ?? {}),
      ip: req?.ip ?? null,
      user_agent: req?.headers['user-agent']?.slice(0, 300) ?? null,
    })
    .execute();
}
