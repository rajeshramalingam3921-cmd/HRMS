import { sql } from 'kysely';
import nodemailer from 'nodemailer';
import type { AppConfig } from '../config.js';
import type { DB } from '../db/index.js';
import type { EmailKind } from '../db/types.js';
import type { Encryptor } from './crypto.js';

/**
 * Outgoing email. Off unless EMAIL_DELIVERY=smtp. Messages go through the `email_outbox` table:
 * the request that needs an email only queues it (inside its own work), and a worker sends due
 * messages with retries. Bodies are encrypted at rest and cleared once a message is finished.
 *
 * Only account emails are sent (invitations and password resets). In-app notifications are not
 * emailed.
 */

export interface OutgoingMessage { from: string; to: string; subject: string; text: string }
export interface EmailTransport {
  send(msg: OutgoingMessage): Promise<void>;
  close?(): void;
}

export const MAX_ATTEMPTS = 5;
/** Minutes to wait after the 1st, 2nd, 3rd and 4th failed attempt. */
const BACKOFF_MINUTES = [1, 5, 15, 30];
/** A message stuck in SENDING this long (worker crashed mid-send) is retried. */
const STALE_SENDING_MINUTES = 10;

const RESERVED_TLDS = ['local', 'localhost', 'test', 'example', 'invalid', 'internal'];
const RESERVED_DOMAINS = ['example.com', 'example.org', 'example.net'];

/** Why an address must not be emailed, or null when it may be. */
export function recipientBlockReason(address: string, allowedDomains: string[] | undefined): string | null {
  const at = address.lastIndexOf('@');
  if (at < 1 || at === address.length - 1 || /[\s<>,;]/.test(address)) return 'Not a valid email address';
  const domain = address.slice(at + 1).toLowerCase();
  const tld = domain.split('.').pop()!;
  if (RESERVED_TLDS.includes(tld) || RESERVED_DOMAINS.includes(domain)) return 'Reserved test or demo domain; never emailed';
  if (allowedDomains && !allowedDomains.some((d) => domain === d || domain.endsWith(`.${d}`))) {
    return 'Domain not in EMAIL_ALLOWED_DOMAINS';
  }
  return null;
}

export function smtpTransport(config: AppConfig): EmailTransport {
  const t = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    requireTLS: !config.SMTP_SECURE && config.SMTP_REQUIRE_TLS,
    auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return {
    send: async (m) => { await t.sendMail({ from: m.from, to: m.to, subject: m.subject, text: m.text }); },
    close: () => t.close(),
  };
}

/** Error text kept in the delivery log: no newlines, bounded, and never the message body. */
function safeError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return raw.replace(/\s+/g, ' ').slice(0, 300) || 'Unknown error';
}

export interface QueueInput {
  companyId: string | null; kind: EmailKind; userId: string | null; to: string; subject: string; text: string; createdBy: string | null;
}
export type QueueResult = { queued: true; id: string } | { queued: false; id: string; reason: string };

export interface DeliveryResult { sent: number; retrying: number; failed: number; skipped: number }

export class EmailService {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;
  private pendingKick = false;

  constructor(
    private readonly db: DB,
    private readonly encryptor: Encryptor,
    private readonly transport: EmailTransport,
    private readonly config: Pick<AppConfig, 'EMAIL_FROM' | 'EMAIL_ALLOWED_DOMAINS'>,
    private readonly log: { info: (m: string) => void; error: (m: string) => void } = { info: () => {}, error: () => {} },
  ) {}

  /** Queues a message. Addresses that must not be emailed are recorded as SKIPPED with the reason. */
  async queue(db: DB, input: QueueInput): Promise<QueueResult> {
    const reason = recipientBlockReason(input.to, this.config.EMAIL_ALLOWED_DOMAINS);
    const row = await db.insertInto('email_outbox').values({
      company_id: input.companyId, kind: input.kind, user_id: input.userId, to_address: input.to.toLowerCase(), subject: input.subject,
      body_enc: reason ? null : this.encryptor.encrypt(input.text), status: reason ? 'SKIPPED' : 'QUEUED',
      last_error: reason, created_by: input.createdBy,
    }).returning('id').executeTakeFirstOrThrow();
    return reason ? { queued: false, id: row.id, reason } : { queued: true, id: row.id };
  }

  /** Sends due messages. Safe to run from several processes: rows are claimed with SKIP LOCKED. */
  async deliverDue(limit = 20, now = new Date()): Promise<DeliveryResult> {
    const result: DeliveryResult = { sent: 0, retrying: 0, failed: 0, skipped: 0 };
    await this.db.updateTable('email_outbox').set({ status: 'QUEUED', claimed_at: null })
      .where('status', '=', 'SENDING').where('claimed_at', '<', new Date(now.getTime() - STALE_SENDING_MINUTES * 60_000)).execute();
    const claimed = await sql<{ id: string; to_address: string; subject: string; body_enc: string; attempts: number }>`
      UPDATE email_outbox SET status = 'SENDING', claimed_at = ${now}, attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM email_outbox WHERE status = 'QUEUED' AND next_attempt_at <= ${now}
        ORDER BY next_attempt_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING id, to_address, subject, body_enc, attempts`.execute(this.db);

    for (const m of claimed.rows) {
      // The allow-list may have changed since the message was queued.
      const reason = recipientBlockReason(m.to_address, this.config.EMAIL_ALLOWED_DOMAINS);
      if (reason) {
        await this.finish(m.id, 'SKIPPED', reason);
        result.skipped++;
        continue;
      }
      try {
        await this.transport.send({ from: this.config.EMAIL_FROM!, to: m.to_address, subject: m.subject, text: this.encryptor.decrypt(m.body_enc) });
        await this.db.updateTable('email_outbox').set({ status: 'SENT', sent_at: new Date(), body_enc: null, last_error: null, claimed_at: null })
          .where('id', '=', m.id).execute();
        result.sent++;
      } catch (e) {
        const error = safeError(e);
        if (m.attempts >= MAX_ATTEMPTS) {
          await this.finish(m.id, 'FAILED', error);
          result.failed++;
          this.log.error(`email ${m.id} failed after ${m.attempts} attempts`);
        } else {
          const wait = BACKOFF_MINUTES[m.attempts - 1] ?? BACKOFF_MINUTES.at(-1)!;
          await this.db.updateTable('email_outbox').set({
            status: 'QUEUED', claimed_at: null, last_error: error, next_attempt_at: new Date(now.getTime() + wait * 60_000),
          }).where('id', '=', m.id).execute();
          result.retrying++;
        }
      }
    }
    return result;
  }

  private async finish(id: string, status: 'FAILED' | 'SKIPPED', error: string) {
    await this.db.updateTable('email_outbox').set({ status, body_enc: null, last_error: error, claimed_at: null }).where('id', '=', id).execute();
  }

  /** Asks the worker to run soon (after a message is queued). No-op unless the worker is started. */
  kick() {
    if (!this.timer) return;
    if (this.running) { this.pendingKick = true; return; }
    setImmediate(() => void this.tick());
  }

  private async tick() {
    if (this.running) return;
    this.running = this.deliverDue().then((r) => {
      if (r.sent || r.failed || r.retrying || r.skipped) this.log.info(`email: ${r.sent} sent, ${r.retrying} to retry, ${r.failed} failed, ${r.skipped} skipped`);
    }).catch((e) => this.log.error(`email worker: ${safeError(e)}`)).finally(() => {
      this.running = null;
      if (this.pendingKick) { this.pendingKick = false; void this.tick(); }
    });
    await this.running;
  }

  start(intervalMs = 15_000) {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
    void this.tick();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
    this.transport.close?.();
  }
}
