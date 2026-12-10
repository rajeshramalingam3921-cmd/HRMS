import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  changePasswordSchema, loginSchema, switchCompanySchema,
  type CompanyMembership, type MeResponse, type Permission,
} from '@peopleos/shared';
import type { DB } from '../db/index.js';
import { getDummyHash, hashPassword, verifyPassword } from '../auth/password.js';
import { loadAuthContext, requireAuth, type AuthContext } from '../auth/plugin.js';
import { createSession, hashToken, SESSION_COOKIE } from '../auth/session.js';
import { writeAudit } from '../lib/audit.js';
import { AppError, badRequest, forbidden } from '../lib/errors.js';
import { parse } from '../lib/validate.js';

const GENERIC_LOGIN_ERROR = 'Invalid email or password, or the account is temporarily locked.';

async function listMemberships(db: DB, userId: string, isSuperAdmin: boolean): Promise<CompanyMembership[]> {
  const explicit = await db
    .selectFrom('company_memberships as m')
    .innerJoin('companies as c', 'c.id', 'm.company_id')
    .select(['c.id', 'c.name', 'c.code', 'c.is_demo', 'm.role'])
    .where('m.user_id', '=', userId)
    .where('c.status', '=', 'ACTIVE')
    .orderBy('m.created_at')
    .execute();
  const result: CompanyMembership[] = explicit.map((r) => ({
    companyId: r.id, companyName: r.name, companyCode: r.code, role: r.role, isDemo: r.is_demo,
  }));
  if (isSuperAdmin) {
    const others = await db
      .selectFrom('companies')
      .select(['id', 'name', 'code', 'is_demo'])
      .where('status', '=', 'ACTIVE')
      .orderBy('name')
      .execute();
    for (const c of others) {
      if (!result.some((m) => m.companyId === c.id)) {
        result.push({ companyId: c.id, companyName: c.name, companyCode: c.code, role: 'SUPER_ADMIN', isDemo: c.is_demo });
      }
    }
  }
  return result;
}

async function buildMe(db: DB, auth: AuthContext): Promise<MeResponse> {
  const memberships = await listMemberships(db, auth.user.id, auth.user.isSuperAdmin);
  return {
    user: auth.user,
    activeCompany: memberships.find((m) => m.companyId === auth.companyId) ?? null,
    memberships,
    permissions: [...auth.permissions] as Permission[],
    employeeScope: auth.employeeScope,
    employeeId: auth.employeeId,
    csrfToken: auth.csrfToken,
  };
}

export async function authRoutes(app: FastifyInstance) {
  const { db, config } = app;
  const cookieOpts = {
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: config.NODE_ENV === 'production',
    path: '/',
    maxAge: config.SESSION_TTL_HOURS * 3600,
  };

  async function revokeCurrent(token: string | undefined) {
    if (!token) return;
    await db.updateTable('sessions').set({ revoked_at: new Date() })
      .where('token_hash', '=', hashToken(token)).where('revoked_at', 'is', null).execute();
  }

  app.post('/api/auth/login', {
    config: { rateLimit: { max: config.LOGIN_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
  }, async (req, reply: FastifyReply) => {
    const body = parse(loginSchema, req.body);
    const user = await db.selectFrom('users').selectAll().where('email', '=', body.email.toLowerCase()).executeTakeFirst();

    if (!user) {
      await verifyPassword(body.password, await getDummyHash()); // equalise timing
      throw new AppError(401, 'INVALID_CREDENTIALS', GENERIC_LOGIN_ERROR);
    }
    const locked = user.locked_until && new Date(user.locked_until).getTime() > Date.now();
    const ok = !locked && user.status === 'ACTIVE' && (await verifyPassword(body.password, user.password_hash));
    if (!ok) {
      if (!locked) {
        const failures = user.failed_login_count + 1;
        const lock = failures >= config.LOGIN_MAX_ATTEMPTS;
        await db.updateTable('users').set({
          failed_login_count: lock ? 0 : failures,
          locked_until: lock ? new Date(Date.now() + config.LOGIN_LOCK_MINUTES * 60_000) : null,
        }).where('id', '=', user.id).execute();
        await writeAudit(db, req, {
          action: lock ? 'auth.account_locked' : 'auth.login_failed',
          entityType: 'user', entityId: user.id, actorUserId: user.id,
        });
      }
      throw new AppError(401, 'INVALID_CREDENTIALS', GENERIC_LOGIN_ERROR);
    }

    // Prevent session fixation: drop any session presented with this request.
    await revokeCurrent(req.cookies[SESSION_COOKIE]);
    await db.updateTable('users').set({ failed_login_count: 0, locked_until: null, last_login_at: new Date() })
      .where('id', '=', user.id).execute();

    const memberships = await listMemberships(db, user.id, user.is_super_admin);
    const { token } = await createSession(db, {
      userId: user.id,
      companyId: memberships[0]?.companyId ?? null,
      ttlHours: config.SESSION_TTL_HOURS,
      ip: req.ip,
      userAgent: req.headers['user-agent'] ?? null,
    });
    await writeAudit(db, req, { action: 'auth.login', entityType: 'user', entityId: user.id, actorUserId: user.id,
      companyId: memberships[0]?.companyId ?? null });
    reply.setCookie(SESSION_COOKIE, token, cookieOpts);

    const auth = await loadAuthContext(db, token, config.SESSION_IDLE_MINUTES);
    if (!auth) throw new AppError(500, 'INTERNAL', 'Could not start session');
    return buildMe(db, auth);
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const auth = requireAuth(req);
    await db.updateTable('sessions').set({ revoked_at: new Date() }).where('id', '=', auth.sessionId).execute();
    await writeAudit(db, req, { action: 'auth.logout', entityType: 'user', entityId: auth.user.id });
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => buildMe(db, requireAuth(req)));

  app.post('/api/auth/switch-company', async (req) => {
    const auth = requireAuth(req);
    const { companyId } = parse(switchCompanySchema, req.body);
    const memberships = await listMemberships(db, auth.user.id, auth.user.isSuperAdmin);
    if (!memberships.some((m) => m.companyId === companyId)) throw forbidden('You are not a member of that company');
    await db.updateTable('sessions').set({ active_company_id: companyId }).where('id', '=', auth.sessionId).execute();
    await writeAudit(db, req, { action: 'auth.switch_company', entityType: 'company', entityId: companyId, companyId });
    const token = req.cookies[SESSION_COOKIE]!;
    const next = await loadAuthContext(db, token, config.SESSION_IDLE_MINUTES);
    if (!next) throw new AppError(401, 'UNAUTHENTICATED', 'Session expired');
    return buildMe(db, next);
  });

  app.post('/api/auth/change-password', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
  }, async (req) => {
    const auth = requireAuth(req);
    const body = parse(changePasswordSchema, req.body);
    const user = await db.selectFrom('users').select('password_hash').where('id', '=', auth.user.id).executeTakeFirstOrThrow();
    if (!(await verifyPassword(body.currentPassword, user.password_hash))) {
      throw badRequest('Current password is incorrect.', { currentPassword: 'Current password is incorrect' });
    }
    if (body.currentPassword === body.newPassword) {
      throw badRequest('Choose a new password.', { newPassword: 'Must differ from the current password' });
    }
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('users').set({ password_hash: await hashPassword(body.newPassword), password_changed_at: new Date() })
        .where('id', '=', auth.user.id).execute();
      // Sign out every other session.
      await trx.updateTable('sessions').set({ revoked_at: new Date() })
        .where('user_id', '=', auth.user.id).where('id', '<>', auth.sessionId).where('revoked_at', 'is', null).execute();
    });
    await writeAudit(db, req, { action: 'auth.password_changed', entityType: 'user', entityId: auth.user.id });
    return { ok: true };
  });

}
