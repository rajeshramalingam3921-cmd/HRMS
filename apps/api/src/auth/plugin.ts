import type { AssistantClient } from '../lib/assistant.js';
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { ROLE_DEFINITIONS, type DataScope, type Permission, type Role } from '@peopleos/shared';
import type { AppConfig } from '../config.js';
import type { DB } from '../db/index.js';
import type { Encryptor } from '../lib/crypto.js';
import { forbidden, unauthorized } from '../lib/errors.js';
import { hashToken, SESSION_COOKIE } from './session.js';

export interface AuthContext {
  sessionId: string;
  csrfToken: string;
  user: { id: string; email: string; fullName: string; isSuperAdmin: boolean; mfaEnabled: boolean };
  /** Active tenant. Every tenant-scoped query MUST filter by this value. */
  companyId: string | null;
  role: Role | null;
  permissions: ReadonlySet<Permission>;
  employeeScope: DataScope | null;
  /** The caller's own employee record in the active company, if any. */
  employeeId: string | null;
  departmentId: string | null;
}

import type { EmailService } from '../lib/email.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
  interface FastifyInstance {
    db: DB;
    config: AppConfig;
    encryptor: Encryptor;
    assistant: AssistantClient | null;
    email: EmailService | null;
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export async function loadAuthContext(db: DB, token: string, idleMinutes: number): Promise<AuthContext | null> {
  const row = await db
    .selectFrom('sessions as s')
    .innerJoin('users as u', 'u.id', 's.user_id')
    .select([
      's.id as sessionId', 's.csrf_token', 's.active_company_id', 's.expires_at', 's.last_seen_at', 's.revoked_at',
      'u.id as userId', 'u.email', 'u.full_name', 'u.is_super_admin', 'u.status', 'u.mfa_enabled',
    ])
    .where('s.token_hash', '=', hashToken(token))
    .executeTakeFirst();
  if (!row || row.revoked_at || row.status !== 'ACTIVE') return null;
  const now = Date.now();
  if (new Date(row.expires_at).getTime() <= now) return null;
  if (now - new Date(row.last_seen_at).getTime() > idleMinutes * 60_000) return null;

  let role: Role | null = null;
  let employeeId: string | null = null;
  let departmentId: string | null = null;
  const companyId = row.active_company_id;
  if (companyId) {
    const membership = await db
      .selectFrom('company_memberships')
      .select('role')
      .where('user_id', '=', row.userId)
      .where('company_id', '=', companyId)
      .where('status', '=', 'ACTIVE')
      .executeTakeFirst();
    if (membership) role = membership.role;
    else if (row.is_super_admin) role = 'SUPER_ADMIN';
    const emp = await db
      .selectFrom('employees')
      .select(['id', 'department_id'])
      .where('company_id', '=', companyId)
      .where('user_id', '=', row.userId)
      .executeTakeFirst();
    employeeId = emp?.id ?? null;
    departmentId = emp?.department_id ?? null;
  }

  // Touch at most once a minute to limit write load.
  if (now - new Date(row.last_seen_at).getTime() > 60_000) {
    await db.updateTable('sessions').set({ last_seen_at: new Date() }).where('id', '=', row.sessionId).execute();
  }

  const def = role ? ROLE_DEFINITIONS[role] : null;
  return {
    sessionId: row.sessionId,
    csrfToken: row.csrf_token,
    user: { id: row.userId, email: row.email, fullName: row.full_name, isSuperAdmin: row.is_super_admin, mfaEnabled: row.mfa_enabled },
    companyId: role ? companyId : null,
    role,
    permissions: new Set(def?.permissions ?? []),
    employeeScope: def?.employeeScope ?? null,
    employeeId,
    departmentId,
  };
}

export const authPlugin = fp(async (app: FastifyInstance) => {
  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (req: FastifyRequest) => {
    const token = req.cookies[SESSION_COOKIE];
    req.auth = token ? await loadAuthContext(app.db, token, app.config.SESSION_IDLE_MINUTES) : null;

    // CSRF: state-changing requests from an authenticated session must echo the
    // per-session token in a header. Cookies are also SameSite=Strict.
    if (req.auth && !SAFE_METHODS.has(req.method)) {
      const header = req.headers['x-csrf-token'];
      if (typeof header !== 'string' || !safeEqual(header, req.auth.csrfToken)) {
        throw forbidden('Invalid or missing CSRF token');
      }
    }
  });
});

/** Route guard: requires an authenticated session. */
export function requireAuth(req: FastifyRequest): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

/** Route guard: requires an active company context and every listed permission. */
export function requirePermission(req: FastifyRequest, ...perms: Permission[]): AuthContext & { companyId: string } {
  const auth = requireAuth(req);
  if (!auth.companyId) throw forbidden('Select a company to continue');
  for (const p of perms) if (!auth.permissions.has(p)) throw forbidden();
  return auth as AuthContext & { companyId: string };
}

export function preHandlerPermission(...perms: Permission[]) {
  return async (req: FastifyRequest, _reply: FastifyReply) => {
    requirePermission(req, ...perms);
  };
}
