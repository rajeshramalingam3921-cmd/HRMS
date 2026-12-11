import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { userCreateSchema, userUpdateSchema, type CompanyUser, type OneTimeLink } from '@peopleos/shared';
import type { DB } from '../db/index.js';
import { hashPassword } from '../auth/password.js';
import { requirePermission } from '../auth/plugin.js';
import { hashToken, newToken } from '../auth/session.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { parse } from '../lib/validate.js';

const idParam = z.object({ id: z.uuid() });
const INVITE_TTL_HOURS = 72;
const RESET_TTL_HOURS = 2;

async function issueLink(db: DB, req: FastifyRequest, baseUrl: string, userId: string, purpose: 'INVITE' | 'RESET'): Promise<OneTimeLink> {
  const token = newToken();
  const expiresAt = new Date(Date.now() + (purpose === 'INVITE' ? INVITE_TTL_HOURS : RESET_TTL_HOURS) * 3600_000);
  // Only the newest link works.
  await db.updateTable('password_reset_tokens').set({ used_at: new Date() }).where('user_id', '=', userId).where('used_at', 'is', null).execute();
  await db.insertInto('password_reset_tokens').values({
    token_hash: hashToken(token), user_id: userId, created_by: req.auth?.user.id ?? null, purpose, expires_at: expiresAt,
  }).execute();
  return { url: `${baseUrl.replace(/\/$/, '')}/reset-password#token=${token}`, expiresAt: expiresAt.toISOString() };
}

export async function userRoutes(app: FastifyInstance) {
  const { db, config } = app;

  async function linkEmployee(companyId: string, userId: string, employeeId: string | null | undefined) {
    if (employeeId === undefined) return;
    await db.updateTable('employees').set({ user_id: null }).where('company_id', '=', companyId).where('user_id', '=', userId).execute();
    if (employeeId === null) return;
    const emp = await db.selectFrom('employees').select(['id', 'user_id']).where('id', '=', employeeId).where('company_id', '=', companyId).executeTakeFirst();
    if (!emp) throw badRequest('Employee not found.', { employeeId: 'Employee not found' });
    if (emp.user_id && emp.user_id !== userId) throw badRequest('That employee is already linked to another user.', { employeeId: 'Already linked to another user' });
    await db.updateTable('employees').set({ user_id: userId }).where('id', '=', employeeId).where('company_id', '=', companyId).execute();
  }

  app.get('/api/users', async (req): Promise<CompanyUser[]> => {
    const auth = requirePermission(req, 'user.manage');
    const rows = await db.selectFrom('company_memberships as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .leftJoin('employees as e', (j) => j.onRef('e.user_id', '=', 'u.id').on('e.company_id', '=', auth.companyId))
      .select(['u.id', 'u.email', 'u.full_name', 'u.mfa_enabled', 'u.last_login_at', 'm.role', 'm.status',
        'e.id as employee_id', 'e.first_name', 'e.last_name', 'e.employee_code'])
      .where('m.company_id', '=', auth.companyId)
      .orderBy('u.full_name').execute();
    return rows.map((r) => ({
      userId: r.id, email: r.email, fullName: r.full_name, role: r.role, membershipStatus: r.status, mfaEnabled: r.mfa_enabled,
      lastLoginAt: r.last_login_at ? new Date(r.last_login_at).toISOString() : null,
      employee: r.employee_id ? { id: r.employee_id, fullName: `${r.first_name} ${r.last_name}`.trim(), employeeCode: r.employee_code! } : null,
    }));
  });

  app.post('/api/users', async (req, reply) => {
    const auth = requirePermission(req, 'user.manage');
    const body = parse(userCreateSchema, req.body);
    const email = body.email.toLowerCase();
    let user = await db.selectFrom('users').select(['id']).where('email', '=', email).executeTakeFirst();
    let created = false;
    if (!user) {
      // Unusable random password until the invite link is used.
      user = await db.insertInto('users').values({ email, full_name: body.fullName, password_hash: await hashPassword(randomBytes(32).toString('hex')) })
        .returning('id').executeTakeFirstOrThrow();
      created = true;
    }
    const existing = await db.selectFrom('company_memberships').select('id').where('user_id', '=', user.id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (existing) throw badRequest('This person already has access to this company.', { email: 'Already a member' });
    await db.insertInto('company_memberships').values({ user_id: user.id, company_id: auth.companyId, role: body.role }).execute();
    await linkEmployee(auth.companyId, user.id, body.employeeId);
    await writeAudit(db, req, { action: 'user.added', entityType: 'user', entityId: user.id, changedFields: ['role', ...(body.employeeId ? ['employeeId'] : [])], metadata: { role: body.role } });
    // Existing accounts keep their password; only new accounts get an invite link.
    const invite = created ? await issueLink(db, req, config.APP_BASE_URL, user.id, 'INVITE') : null;
    return reply.code(201).send({ userId: user.id, invite });
  });

  app.patch('/api/users/:id', async (req) => {
    const auth = requirePermission(req, 'user.manage');
    const { id } = parse(idParam, req.params);
    const body = parse(userUpdateSchema, req.body);
    const m = await db.selectFrom('company_memberships').select(['id', 'role']).where('user_id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!m) throw notFound('User not found');
    if (id === auth.user.id && (body.role || body.membershipStatus)) throw forbidden('You cannot change your own role or access.');
    if (body.role || body.membershipStatus) {
      await db.updateTable('company_memberships').set({ role: body.role, status: body.membershipStatus }).where('id', '=', m.id).execute();
    }
    if (body.membershipStatus === 'SUSPENDED') {
      // End sessions that are currently working in this company.
      await db.updateTable('sessions').set({ revoked_at: new Date() })
        .where('user_id', '=', id).where('active_company_id', '=', auth.companyId).where('revoked_at', 'is', null).execute();
    }
    await linkEmployee(auth.companyId, id, body.employeeId);
    await writeAudit(db, req, { action: 'user.updated', entityType: 'user', entityId: id,
      changedFields: Object.keys(body).filter((k) => (body as Record<string, unknown>)[k] !== undefined), metadata: { role: body.role, status: body.membershipStatus } });
    return { ok: true };
  });

  app.post('/api/users/:id/reset-link', async (req) => {
    const auth = requirePermission(req, 'user.manage');
    const { id } = parse(idParam, req.params);
    const m = await db.selectFrom('company_memberships').select('id').where('user_id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!m) throw notFound('User not found');
    const target = await db.selectFrom('users').select('is_super_admin').where('id', '=', id).executeTakeFirstOrThrow();
    if (target.is_super_admin && !auth.user.isSuperAdmin) throw forbidden('Only a super administrator can reset this account.');
    const link = await issueLink(db, req, config.APP_BASE_URL, id, 'RESET');
    await writeAudit(db, req, { action: 'user.reset_link_issued', entityType: 'user', entityId: id });
    return link;
  });
}
