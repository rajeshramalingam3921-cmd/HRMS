import { sql, type Kysely } from 'kysely';

/**
 * Outgoing email queue. Nothing is queued unless EMAIL_DELIVERY=smtp, so existing installations
 * keep showing one-time links to the administrator.
 *
 * The message body can hold a one-time sign-in link, so it is stored encrypted with
 * DATA_ENCRYPTION_KEY and cleared as soon as the message is sent, skipped or given up on. Only the
 * recipient, subject, status and error stay, for the delivery log.
 *
 * Rollback: `down` drops the table. Queued messages that were not sent yet are lost; the links in
 * them can be issued again from Users & roles.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE TABLE email_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid REFERENCES companies(id),
    kind text NOT NULL CHECK (kind IN ('INVITE','PASSWORD_RESET')),
    user_id uuid REFERENCES users(id),
    to_address text NOT NULL CHECK (length(to_address) BETWEEN 3 AND 320),
    subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
    body_enc text,
    status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENDING','SENT','FAILED','SKIPPED')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    claimed_at timestamptz,
    last_error text CHECK (length(last_error) <= 500),
    created_by uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    CONSTRAINT email_outbox_body_while_pending CHECK ((status IN ('QUEUED','SENDING')) = (body_enc IS NOT NULL)),
    CONSTRAINT email_outbox_sent_at CHECK ((status = 'SENT') = (sent_at IS NOT NULL))
  )`.execute(db);
  await sql`CREATE INDEX email_outbox_due ON email_outbox (next_attempt_at) WHERE status IN ('QUEUED','SENDING')`.execute(db);
  await sql`CREATE INDEX email_outbox_company ON email_outbox (company_id, created_at DESC)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS email_outbox`.execute(db);
}
