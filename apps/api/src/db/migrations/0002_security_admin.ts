import { sql, type Kysely } from 'kysely';

/**
 * Phase 2: MFA, password reset tokens, login challenges, membership status, notifications.
 * Additive only. `down` drops the new objects and columns (MFA enrolments and notifications are lost).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE users
    ADD COLUMN mfa_secret_enc text,
    ADD COLUMN mfa_pending_secret_enc text,
    ADD COLUMN mfa_last_step bigint,
    ADD COLUMN mfa_recovery_hashes text[] NOT NULL DEFAULT '{}'`.execute(db);

  await sql`ALTER TABLE company_memberships
    ADD COLUMN status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED'))`.execute(db);

  await sql`
    CREATE TABLE login_challenges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      token_hash text NOT NULL UNIQUE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      attempts integer NOT NULL DEFAULT 0,
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    )`.execute(db);

  await sql`
    CREATE TABLE password_reset_tokens (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      token_hash text NOT NULL UNIQUE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      purpose text NOT NULL CHECK (purpose IN ('INVITE','RESET')),
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    )`.execute(db);
  await sql`CREATE INDEX password_reset_tokens_user_idx ON password_reset_tokens(user_id)`.execute(db);

  await sql`
    CREATE TABLE notifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type text NOT NULL,
      title text NOT NULL,
      body text,
      link text,
      read_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    )`.execute(db);
  await sql`CREATE INDEX notifications_user_idx ON notifications(user_id, company_id, created_at DESC)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS notifications`.execute(db);
  await sql`DROP TABLE IF EXISTS password_reset_tokens`.execute(db);
  await sql`DROP TABLE IF EXISTS login_challenges`.execute(db);
  await sql`ALTER TABLE company_memberships DROP COLUMN IF EXISTS status`.execute(db);
  await sql`ALTER TABLE users DROP COLUMN IF EXISTS mfa_secret_enc, DROP COLUMN IF EXISTS mfa_pending_secret_enc,
    DROP COLUMN IF EXISTS mfa_last_step, DROP COLUMN IF EXISTS mfa_recovery_hashes`.execute(db);
}
