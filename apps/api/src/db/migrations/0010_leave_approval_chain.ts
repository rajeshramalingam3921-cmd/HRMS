import { sql, type Kysely } from 'kysely';

/**
 * Multi-level leave approval.
 *
 * - leave_types.approval_steps: the company's chain for that type, e.g.
 *   [{"kind":"MANAGER","minDays":0},{"kind":"HR","minDays":5}]. Default is one manager step,
 *   which is how every request was approved before this migration.
 * - leave_requests.approval_chain: the chain resolved when the request was made (who the
 *   manager and skip-level manager were), so later org changes do not alter a pending request.
 *   Existing pending requests get a single MANAGER step; decided requests keep NULL (decided
 *   before chains existed; their decision is still on the request row).
 * - leave_approvals: one row per step decision, append-only, at most one decision per person
 *   per request (no one approves two levels of the same request).
 *
 * Rollback: `down` drops the table and columns. Step decisions recorded after the migration are
 * lost; the final decision stays on leave_requests. Back up first.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE leave_types ADD COLUMN approval_steps jsonb NOT NULL DEFAULT '[{"kind":"MANAGER","minDays":0}]'::jsonb
      CHECK (jsonb_typeof(approval_steps) = 'array' AND jsonb_array_length(approval_steps) BETWEEN 1 AND 3)`.execute(db);
  await sql`ALTER TABLE leave_requests ADD COLUMN approval_chain jsonb CHECK (approval_chain IS NULL OR jsonb_typeof(approval_chain) = 'array')`.execute(db);
  await sql`ALTER TABLE leave_requests ADD COLUMN current_step smallint NOT NULL DEFAULT 0 CHECK (current_step >= 0)`.execute(db);
  await sql`UPDATE leave_requests SET approval_chain = '[{"kind":"MANAGER"}]'::jsonb WHERE status = 'PENDING'`.execute(db);

  await sql`
    CREATE TABLE leave_approvals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      request_id uuid NOT NULL,
      step smallint NOT NULL CHECK (step >= 0),
      kind text NOT NULL CHECK (kind IN ('MANAGER','SKIP_LEVEL','HR')),
      decision text NOT NULL CHECK (decision IN ('APPROVED','REJECTED')),
      decided_by uuid NOT NULL REFERENCES users(id),
      note text,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, request_id) REFERENCES leave_requests(company_id, id) ON DELETE CASCADE,
      UNIQUE (request_id, step),
      UNIQUE (request_id, decided_by),
      CHECK (decision = 'APPROVED' OR note IS NOT NULL)
    )`.execute(db);
  await sql`
    CREATE FUNCTION leave_approvals_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'leave approval decisions cannot be changed or deleted' USING ERRCODE = 'check_violation';
    END $$`.execute(db);
  await sql`CREATE TRIGGER leave_approvals_append_only BEFORE UPDATE OR DELETE ON leave_approvals
    FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION leave_approvals_append_only()`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS leave_approvals`.execute(db);
  await sql`DROP FUNCTION IF EXISTS leave_approvals_append_only()`.execute(db);
  await sql`ALTER TABLE leave_requests DROP COLUMN IF EXISTS current_step, DROP COLUMN IF EXISTS approval_chain`.execute(db);
  await sql`ALTER TABLE leave_types DROP COLUMN IF EXISTS approval_steps`.execute(db);
}
