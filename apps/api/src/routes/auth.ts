import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  changePasswordSchema, forgotPasswordSchema, loginSchema, mfaCodeSchema, mfaDisableSchema, mfaVerifySchema, resetPasswordSchema,
  switchCompanySchema, type AuthOptions, type CompanyMembership, type MeResponse, type MfaChallengeResponse, type MfaSetupResponse,
  type Permission, type SessionInfo,
} from '@peopleos/shared';
import type { DB } from '../db/index.js';
import { getDummyHash, hashPassword, verifyPassword } from '../auth/password.js';
import { loadAuthContext, requireAuth, type AuthContext } from '../auth/plugin.js';
import { createSession, hashToken, newToken, SESSION_COOKIE } from '../auth/session.js';
import { generateRecoveryCodes, generateSecret, otpauthUri, verifyTotp } from '../auth/totp.js';
import { deliverAccountLink } from '../lib/accountLinks.js';
import { recipientBlockReason } from '../lib/email.js';
import { writeAudit } from '../lib/audit.js';
import { sha256 } from '../lib/crypto.js';
import { AppError, badRequest, forbidden, notFound } from '../lib/errors.js';
import { parse } from '../lib/validate.js';

const GENERIC_LOGIN_ERROR = 'Invalid email or password, or the account is temporarily locked.';
const CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_CHALLENGE_ATTEMPTS = 5;

export async function listMemberships(db: DB, userId: string, isSuperAdmin: boolean): Promise<CompanyMembership[]> {
  const explicit = await db
    .selectFrom('company_memberships as m')
    .innerJoin('companies as c', 'c.id', 'm.company_id')
    .select(['c.id', 'c.name', 'c.code', 'c.is_demo', 'm.role'])
    .where('m.user_id', '=', userId)
    .where('m.status', '=', 'ACTIVE')
    .where('c.status', '=', 'ACTIVE')
    .orderBy('m.created_at')
    .execute();
  const result: CompanyMembership[] = explicit.map((r) => ({
    companyId: r.id, companyName: r.name, companyCode: r.code, role: r.role, isDemo: r.is_demo,
  }));
  if (isSuperAdmin) {
    const others = await db.selectFrom('companies').select(['id', 'name', 'code', 'is_demo'])
      .where('status', '=', 'ACTIVE').orderBy('name').execute();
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
  const { db, config, encryptor } = app;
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

  async function recordFailure(req: FastifyRequest, user: { id: string; failed_login_count: number }) {
    const failures = user.failed_login_count + 1;
    const lock = failures >= config.LOGIN_MAX_ATTEMPTS;
    await db.updateTable('users').set({
      failed_login_count: lock ? 0 : failures,
      locked_until: lock ? new Date(Date.now() + config.LOGIN_LOCK_MINUTES * 60_000) : null,
    }).where('id', '=', user.id).execute();
    await writeAudit(db, req, { action: lock ? 'auth.account_locked' : 'auth.login_failed', entityType: 'user', entityId: user.id, actorUserId: user.id });
  }

  /** Completes sign-in once all factors are verified. */
  async function startSession(req: FastifyRequest, reply: FastifyReply, userId: string, isSuperAdmin: boolean, method: string) {
    await revokeCurrent(req.cookies[SESSION_COOKIE]); // prevent session fixation
    await db.updateTable('users').set({ failed_login_count: 0, locked_until: null, last_login_at: new Date() }).where('id', '=', userId).execute();
    const memberships = await listMemberships(db, userId, isSuperAdmin);
    const { token } = await createSession(db, {
      userId, companyId: memberships[0]?.companyId ?? null, ttlHours: config.SESSION_TTL_HOURS,
      ip: req.ip, userAgent: req.headers['user-agent'] ?? null,
    });
    await writeAudit(db, req, { action: 'auth.login', entityType: 'user', entityId: userId, actorUserId: userId,
      companyId: memberships[0]?.companyId ?? null, metadata: { method } });
    reply.setCookie(SESSION_COOKIE, token, cookieOpts);
    const auth = await loadAuthContext(db, token, config.SESSION_IDLE_MINUTES);
    if (!auth) throw new AppError(500, 'INTERNAL', 'Could not start session');
    return buildMe(db, auth);
  }

  app.post('/api/auth/login', {
    config: { rateLimit: { max: config.LOGIN_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
  }, async (req, reply): Promise<MeResponse | MfaChallengeResponse> => {
    const body = parse(loginSchema, req.body);
    const user = await db.selectFrom('users').selectAll().where('email', '=', body.email.toLowerCase()).executeTakeFirst();
    if (!user) {
      await verifyPassword(body.password, await getDummyHash());
      throw new AppError(401, 'INVALID_CREDENTIALS', GENERIC_LOGIN_ERROR);
    }
    const locked = user.locked_until && new Date(user.locked_until).getTime() > Date.now();
    const ok = !locked && user.status === 'ACTIVE' && (await verifyPassword(body.password, user.password_hash));
    if (!ok) {
      if (!locked) await recordFailure(req, user);
      throw new AppError(401, 'INVALID_CREDENTIALS', GENERIC_LOGIN_ERROR);
    }
    if (user.mfa_enabled) {
      const challengeToken = newToken();
      await db.insertInto('login_challenges').values({
        token_hash: hashToken(challengeToken), user_id: user.id, expires_at: new Date(Date.now() + CHALLENGE_TTL_MS),
      }).execute();
      return { mfaRequired: true, challengeToken };
    }
    return startSession(req, reply, user.id, user.is_super_admin, 'password');
  });

  app.post('/api/auth/mfa/verify', {
    config: { rateLimit: { max: config.LOGIN_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const body = parse(mfaVerifySchema, req.body);
    const challenge = await db.selectFrom('login_challenges').selectAll().where('token_hash', '=', hashToken(body.challengeToken)).executeTakeFirst();
    const invalid = new AppError(401, 'INVALID_MFA', 'The code is incorrect or has expired. Sign in again if the problem continues.');
    if (!challenge || challenge.used_at || new Date(challenge.expires_at).getTime() < Date.now() || challenge.attempts >= MAX_CHALLENGE_ATTEMPTS) throw invalid;
    const user = await db.selectFrom('users').selectAll().where('id', '=', challenge.user_id).executeTakeFirstOrThrow();
    if (user.status !== 'ACTIVE' || !user.mfa_enabled || !user.mfa_secret_enc) throw invalid;

    const code = body.code.replace(/\s/g, '').toUpperCase();
    let method = 'totp';
    let accepted = false;
    if (/^\d{6}$/.test(code)) {
      const step = verifyTotp(encryptor.decrypt(user.mfa_secret_enc), code, user.mfa_last_step);
      if (step !== null) {
        accepted = true;
        await db.updateTable('users').set({ mfa_last_step: step }).where('id', '=', user.id).execute();
      }
    } else {
      const h = sha256(code);
      if (user.mfa_recovery_hashes.includes(h)) {
        accepted = true;
        method = 'recovery_code';
        await db.updateTable('users').set({ mfa_recovery_hashes: user.mfa_recovery_hashes.filter((x) => x !== h) }).where('id', '=', user.id).execute();
      }
    }
    if (!accepted) {
      await db.updateTable('login_challenges').set((eb) => ({ attempts: eb('attempts', '+', 1) })).where('id', '=', challenge.id).execute();
      await writeAudit(db, req, { action: 'auth.mfa_failed', entityType: 'user', entityId: user.id, actorUserId: user.id });
      throw invalid;
    }
    await db.updateTable('login_challenges').set({ used_at: new Date() }).where('id', '=', challenge.id).execute();
    return startSession(req, reply, user.id, user.is_super_admin, method);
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
    const next = await loadAuthContext(db, req.cookies[SESSION_COOKIE]!, config.SESSION_IDLE_MINUTES);
    if (!next) throw new AppError(401, 'UNAUTHENTICATED', 'Session expired');
    return buildMe(db, next);
  });

  app.post('/api/auth/change-password', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const auth = requireAuth(req);
    const body = parse(changePasswordSchema, req.body);
    const user = await db.selectFrom('users').select('password_hash').where('id', '=', auth.user.id).executeTakeFirstOrThrow();
    if (!(await verifyPassword(body.currentPassword, user.password_hash))) {
      throw badRequest('Current password is incorrect.', { currentPassword: 'Current password is incorrect' });
    }
    if (body.currentPassword === body.newPassword) throw badRequest('Choose a new password.', { newPassword: 'Must differ from the current password' });
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('users').set({ password_hash: await hashPassword(body.newPassword), password_changed_at: new Date() })
        .where('id', '=', auth.user.id).execute();
      await trx.updateTable('sessions').set({ revoked_at: new Date() })
        .where('user_id', '=', auth.user.id).where('id', '<>', auth.sessionId).where('revoked_at', 'is', null).execute();
    });
    await writeAudit(db, req, { action: 'auth.password_changed', entityType: 'user', entityId: auth.user.id });
    return { ok: true };
  });

  // ---------- Self-service password reset (only with email delivery on) ----------
  app.get('/api/auth/options', async (): Promise<AuthOptions> => ({ passwordResetByEmail: !!app.email }));

  /**
   * Always answers the same way, whether or not the address has an account, so it cannot be used
   * to find out who works where. A reset is emailed only to an active account with access to at
   * least one active company, and at most one every 5 minutes per account.
   */
  app.post('/api/auth/forgot-password', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const body = parse(forgotPasswordSchema, req.body);
    const email = app.email;
    if (!email) throw new AppError(404, 'NOT_AVAILABLE', 'Password reset by email is not turned on. Ask your administrator for a reset link.');
    const answer = { ok: true, message: 'If that address belongs to an active account, a reset link is on its way.' };
    const user = await db.selectFrom('users').select(['id', 'email', 'full_name', 'is_super_admin', 'status'])
      .where('email', '=', body.email.toLowerCase()).executeTakeFirst();
    if (!user || user.status !== 'ACTIVE') return answer;
    const memberships = await listMemberships(db, user.id, user.is_super_admin);
    if (memberships.length === 0) return answer;
    // An address that may not be emailed gets no link at all (it would only invalidate an existing one).
    if (recipientBlockReason(user.email, config.EMAIL_ALLOWED_DOMAINS)) return answer;
    const recent = await db.selectFrom('email_outbox').select('id').where('user_id', '=', user.id).where('kind', '=', 'PASSWORD_RESET')
      .where('created_at', '>', new Date(Date.now() - 5 * 60_000)).executeTakeFirst();
    if (recent) return answer;
    const link = await deliverAccountLink(db, email, config.APP_BASE_URL, {
      userId: user.id, toAddress: user.email, fullName: user.full_name, purpose: 'RESET', companyId: null, companyName: memberships[0]!.companyName,
      createdBy: null, createdByName: null,
    });
    await writeAudit(db, req, { action: 'auth.password_reset_requested', entityType: 'user', entityId: user.id, actorUserId: user.id,
      metadata: { delivery: link.delivery } });
    return answer;
  });

  // ---------- Password reset / invitation (token issued by an administrator or by email) ----------
  app.post('/api/auth/reset-password', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const body = parse(resetPasswordSchema, req.body);
    const row = await db.selectFrom('password_reset_tokens').selectAll().where('token_hash', '=', hashToken(body.token)).executeTakeFirst();
    if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) {
      throw badRequest('This link is invalid or has expired. Ask your administrator for a new one.');
    }
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('users').set({ password_hash: await hashPassword(body.newPassword), password_changed_at: new Date(), failed_login_count: 0, locked_until: null })
        .where('id', '=', row.user_id).execute();
      await trx.updateTable('password_reset_tokens').set({ used_at: new Date() }).where('user_id', '=', row.user_id).where('used_at', 'is', null).execute();
      await trx.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', row.user_id).where('revoked_at', 'is', null).execute();
    });
    await writeAudit(db, req, { action: row.purpose === 'INVITE' ? 'auth.invite_accepted' : 'auth.password_reset', entityType: 'user', entityId: row.user_id, actorUserId: row.user_id });
    return { ok: true };
  });

  // ---------- MFA enrolment ----------
  app.post('/api/auth/mfa/setup', async (req): Promise<MfaSetupResponse> => {
    const auth = requireAuth(req);
    if (auth.user.mfaEnabled) throw badRequest('Two-factor authentication is already enabled.');
    const secret = generateSecret();
    await db.updateTable('users').set({ mfa_pending_secret_enc: encryptor.encrypt(secret) }).where('id', '=', auth.user.id).execute();
    return { secret, otpauthUri: otpauthUri(secret, auth.user.email) };
  });

  app.post('/api/auth/mfa/enable', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const auth = requireAuth(req);
    const { code } = parse(mfaCodeSchema, req.body);
    const user = await db.selectFrom('users').select(['mfa_pending_secret_enc', 'mfa_enabled']).where('id', '=', auth.user.id).executeTakeFirstOrThrow();
    if (user.mfa_enabled) throw badRequest('Two-factor authentication is already enabled.');
    if (!user.mfa_pending_secret_enc) throw badRequest('Start setup first.');
    const secret = encryptor.decrypt(user.mfa_pending_secret_enc);
    const step = verifyTotp(secret, code, null);
    if (step === null) throw badRequest('That code is not valid. Check your device clock and try again.', { code: 'Invalid code' });
    const recoveryCodes = generateRecoveryCodes();
    await db.updateTable('users').set({
      mfa_enabled: true, mfa_secret_enc: user.mfa_pending_secret_enc, mfa_pending_secret_enc: null, mfa_last_step: step,
      mfa_recovery_hashes: recoveryCodes.map(sha256),
    }).where('id', '=', auth.user.id).execute();
    await writeAudit(db, req, { action: 'auth.mfa_enabled', entityType: 'user', entityId: auth.user.id });
    return { recoveryCodes };
  });

  app.post('/api/auth/mfa/disable', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const auth = requireAuth(req);
    const body = parse(mfaDisableSchema, req.body);
    const user = await db.selectFrom('users').selectAll().where('id', '=', auth.user.id).executeTakeFirstOrThrow();
    if (!user.mfa_enabled || !user.mfa_secret_enc) throw badRequest('Two-factor authentication is not enabled.');
    const pwOk = await verifyPassword(body.password, user.password_hash);
    const codeOk = verifyTotp(encryptor.decrypt(user.mfa_secret_enc), body.code, user.mfa_last_step) !== null
      || user.mfa_recovery_hashes.includes(sha256(body.code.toUpperCase()));
    if (!pwOk || !codeOk) throw badRequest('Password or code is incorrect.');
    await db.updateTable('users').set({ mfa_enabled: false, mfa_secret_enc: null, mfa_pending_secret_enc: null, mfa_last_step: null, mfa_recovery_hashes: [] })
      .where('id', '=', auth.user.id).execute();
    await writeAudit(db, req, { action: 'auth.mfa_disabled', entityType: 'user', entityId: auth.user.id });
    return { ok: true };
  });

  // ---------- Sessions ----------
  app.get('/api/auth/sessions', async (req): Promise<SessionInfo[]> => {
    const auth = requireAuth(req);
    const rows = await db.selectFrom('sessions').select(['id', 'ip', 'user_agent', 'created_at', 'last_seen_at'])
      .where('user_id', '=', auth.user.id).where('revoked_at', 'is', null).where('expires_at', '>', new Date())
      .orderBy('last_seen_at', 'desc').limit(50).execute();
    return rows.map((r) => ({
      id: r.id, current: r.id === auth.sessionId, ip: r.ip, userAgent: r.user_agent,
      createdAt: new Date(r.created_at).toISOString(), lastSeenAt: new Date(r.last_seen_at).toISOString(),
    }));
  });

  app.post('/api/auth/sessions/:id/revoke', async (req) => {
    const auth = requireAuth(req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const res = await db.updateTable('sessions').set({ revoked_at: new Date() })
      .where('id', '=', id).where('user_id', '=', auth.user.id).where('revoked_at', 'is', null).executeTakeFirst();
    if (Number(res.numUpdatedRows) !== 1) throw notFound('Session not found');
    await writeAudit(db, req, { action: 'auth.session_revoked', entityType: 'user', entityId: auth.user.id });
    return { ok: true };
  });
}
