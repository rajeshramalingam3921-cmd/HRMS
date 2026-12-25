import { createHash, randomBytes } from 'node:crypto';
import type { DB } from '../db/index.js';

export const SESSION_COOKIE = 'pos_session';

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Only a SHA-256 of the session token is stored; a DB leak does not yield usable sessions. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function createSession(
  db: DB,
  opts: { userId: string; companyId: string | null; ttlHours: number; ip: string | null; userAgent: string | null },
) {
  const token = newToken();
  const csrfToken = newToken();
  await db
    .insertInto('sessions')
    .values({
      token_hash: hashToken(token),
      csrf_token: csrfToken,
      user_id: opts.userId,
      active_company_id: opts.companyId,
      ip: opts.ip,
      user_agent: opts.userAgent?.slice(0, 300) ?? null,
      expires_at: new Date(Date.now() + opts.ttlHours * 3600_000),
    })
    .execute();
  return { token, csrfToken };
}
