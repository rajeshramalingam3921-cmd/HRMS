import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import type { NotificationItem } from '@peopleos/shared';
import { requirePermission } from '../auth/plugin.js';
import { parse } from '../lib/validate.js';

export async function notificationRoutes(app: FastifyInstance) {
  const { db } = app;
  app.get('/api/notifications', async (req): Promise<{ unread: number; items: NotificationItem[] }> => {
    const auth = requirePermission(req);
    const base = db.selectFrom('notifications').where('user_id', '=', auth.user.id).where('company_id', '=', auth.companyId);
    const [{ unread }, rows] = await Promise.all([
      base.select(sql<number>`count(*) FILTER (WHERE read_at IS NULL)::int`.as('unread')).executeTakeFirstOrThrow(),
      base.selectAll().orderBy('created_at', 'desc').limit(30).execute(),
    ]);
    return {
      unread,
      items: rows.map((r) => ({ id: r.id, type: r.type, title: r.title, body: r.body, link: r.link,
        readAt: r.read_at ? new Date(r.read_at).toISOString() : null, createdAt: new Date(r.created_at).toISOString() })),
    };
  });
  app.post('/api/notifications/:id/read', async (req) => {
    const auth = requirePermission(req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    await db.updateTable('notifications').set({ read_at: new Date() }).where('id', '=', id).where('user_id', '=', auth.user.id).where('read_at', 'is', null).execute();
    return { ok: true };
  });
  app.post('/api/notifications/read-all', async (req) => {
    const auth = requirePermission(req);
    await db.updateTable('notifications').set({ read_at: new Date() }).where('user_id', '=', auth.user.id).where('company_id', '=', auth.companyId).where('read_at', 'is', null).execute();
    return { ok: true };
  });
}
