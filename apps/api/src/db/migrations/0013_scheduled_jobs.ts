import { sql, type Kysely } from 'kysely';

/**
 * Built-in daily jobs and expiry alerts.
 *
 * - scheduled_job_runs: one row per company, job and local date. The primary key is the claim, so
 *   several API instances never run the same job for the same company twice on one day.
 * - employee_documents / certifications .expiry_alert_stage + expiry_alert_on: which alert was
 *   last sent (SOON or EXPIRED) and for which expiry date, so each stage is announced once and a
 *   changed expiry date is announced again. Existing rows start with no alert sent.
 *
 * Rollback: `down` drops the table and the columns. Nothing else is touched; the only effect is
 * that alerts already sent may be sent once more after migrating up again.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE scheduled_job_runs (
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      job text NOT NULL CHECK (job IN ('LEARNING_AUTOMATION','EXPIRY_ALERTS')),
      run_date date NOT NULL,
      status text NOT NULL CHECK (status IN ('RUNNING','SUCCEEDED','FAILED')),
      attempts smallint NOT NULL DEFAULT 1,
      summary jsonb,
      error text,
      started_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz,
      PRIMARY KEY (company_id, job, run_date)
    )`.execute(db);
  for (const t of ['employee_documents', 'certifications']) {
    await sql`ALTER TABLE ${sql.table(t)}
      ADD COLUMN expiry_alert_stage text CHECK (expiry_alert_stage IN ('SOON','EXPIRED')),
      ADD COLUMN expiry_alert_on date`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const t of ['employee_documents', 'certifications']) {
    await sql`ALTER TABLE ${sql.table(t)} DROP COLUMN IF EXISTS expiry_alert_stage, DROP COLUMN IF EXISTS expiry_alert_on`.execute(db);
  }
  await sql`DROP TABLE IF EXISTS scheduled_job_runs`.execute(db);
}
