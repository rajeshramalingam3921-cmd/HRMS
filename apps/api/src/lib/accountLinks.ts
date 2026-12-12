import type { OneTimeLink } from '@peopleos/shared';
import type { DB } from '../db/index.js';
import { hashToken, newToken } from '../auth/session.js';
import type { EmailService } from './email.js';

export const INVITE_TTL_HOURS = 72;
export const RESET_TTL_HOURS = 2;

type Purpose = 'INVITE' | 'RESET';

/** Creates a one-time link. Only the newest link for a user works. The token is in the URL fragment. */
export async function issueToken(db: DB, baseUrl: string, userId: string, purpose: Purpose, createdBy: string | null) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + (purpose === 'INVITE' ? INVITE_TTL_HOURS : RESET_TTL_HOURS) * 3600_000);
  await db.updateTable('password_reset_tokens').set({ used_at: new Date() }).where('user_id', '=', userId).where('used_at', 'is', null).execute();
  await db.insertInto('password_reset_tokens').values({
    token_hash: hashToken(token), user_id: userId, created_by: createdBy, purpose, expires_at: expiresAt,
  }).execute();
  return { url: `${baseUrl.replace(/\/$/, '')}/reset-password#token=${token}`, expiresAt };
}

const fmt = (d: Date) => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export function inviteEmail(p: { fullName: string; companyName: string; invitedBy: string | null; url: string; expiresAt: Date }) {
  return {
    subject: 'You have been invited to PeopleOS',
    text: [
      `Hello ${p.fullName},`,
      '',
      `${p.invitedBy ?? 'An administrator'} has given you access to ${p.companyName} on NUVYENTRA PeopleOS.`,
      'Choose your password with this link (it works once):',
      '',
      p.url,
      '',
      `The link expires at ${fmt(p.expiresAt)}. If you did not expect this email, you can ignore it.`,
    ].join('\n'),
  };
}

export function resetEmail(p: { fullName: string; url: string; expiresAt: Date; requestedBySelf: boolean }) {
  return {
    subject: 'Reset your PeopleOS password',
    text: [
      `Hello ${p.fullName},`,
      '',
      p.requestedBySelf ? 'Someone asked to reset the password of your NUVYENTRA PeopleOS account.' : 'An administrator has issued a password reset for your NUVYENTRA PeopleOS account.',
      'Choose a new password with this link (it works once, and signs out your other sessions):',
      '',
      p.url,
      '',
      `The link expires at ${fmt(p.expiresAt)}. If you did not ask for this, ignore this email: your password stays the same.`,
    ].join('\n'),
  };
}

/**
 * Issues a link and either emails it (when email is on and the address may be emailed) or returns it
 * to be shown once. The emailed link is never returned.
 */
export async function deliverAccountLink(db: DB, email: EmailService | null, baseUrl: string, p: {
  userId: string; toAddress: string; fullName: string; purpose: Purpose; companyId: string | null; companyName: string;
  createdBy: string | null; createdByName: string | null;
}): Promise<OneTimeLink> {
  const link = await issueToken(db, baseUrl, p.userId, p.purpose, p.createdBy);
  if (!email) return { delivery: 'LINK', url: link.url, expiresAt: link.expiresAt.toISOString(), notEmailedReason: null };
  const msg = p.purpose === 'INVITE'
    ? inviteEmail({ fullName: p.fullName, companyName: p.companyName, invitedBy: p.createdByName, url: link.url, expiresAt: link.expiresAt })
    : resetEmail({ fullName: p.fullName, url: link.url, expiresAt: link.expiresAt, requestedBySelf: !p.createdBy });
  const q = await email.queue(db, {
    companyId: p.companyId, kind: p.purpose === 'INVITE' ? 'INVITE' : 'PASSWORD_RESET', userId: p.userId,
    to: p.toAddress, subject: msg.subject, text: msg.text, createdBy: p.createdBy,
  });
  if (!q.queued) return { delivery: 'LINK', url: link.url, expiresAt: link.expiresAt.toISOString(), notEmailedReason: q.reason };
  email.kick();
  return { delivery: 'EMAIL', email: p.toAddress, expiresAt: link.expiresAt.toISOString() };
}
