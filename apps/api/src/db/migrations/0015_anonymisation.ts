import { sql, type Kysely } from 'kysely';

/**
 * Retention and anonymisation of former employees' personal data.
 *
 * - companies.personal_data_retention_years: how long after the exit date personal data is kept.
 *   NULL (the default for every company) means anonymisation is off: PeopleOS has no built-in
 *   retention period, because the right one depends on the company's legal obligations.
 * - employees.anonymised_at, stored_files.removed_at: markers for anonymised people and removed files.
 * - anonymisation_requests: maker-checker record. The approver must be a different person
 *   (database check), and only one open request per employee is allowed.
 * - The employee_documents and leave_approvals guards now allow changes only inside a transaction that
 *   set `peopleos.anonymise = on` (SET LOCAL, used only by the approved anonymisation).
 *
 * Rollback: `down` restores the original guards and drops the table and columns. It cannot restore
 * data that was anonymised; that is irreversible by design. Back up first.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE companies ADD COLUMN personal_data_retention_years smallint CHECK (personal_data_retention_years BETWEEN 1 AND 50)`.execute(db);
  await sql`ALTER TABLE employees ADD COLUMN anonymised_at timestamptz`.execute(db);
  await sql`ALTER TABLE stored_files ADD COLUMN removed_at timestamptz`.execute(db);
  await sql`
    CREATE TABLE anonymisation_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      employee_id uuid NOT NULL,
      status text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','COMPLETED','REJECTED','CANCELLED')),
      reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
      requested_by uuid NOT NULL REFERENCES users(id),
      requested_at timestamptz NOT NULL DEFAULT now(),
      decided_by uuid REFERENCES users(id),
      decided_at timestamptz,
      decision_note text CHECK (length(decision_note) <= 500),
      summary jsonb,
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id),
      CHECK (decided_by IS NULL OR decided_by <> requested_by OR status = 'CANCELLED'),
      CHECK ((status = 'REQUESTED') = (decided_at IS NULL))
    )`.execute(db);
  await sql`CREATE UNIQUE INDEX anonymisation_requests_open ON anonymisation_requests(employee_id) WHERE status = 'REQUESTED'`.execute(db);
  await sql`CREATE INDEX anonymisation_requests_company_idx ON anonymisation_requests(company_id, requested_at DESC)`.execute(db);

  await sql`
    CREATE OR REPLACE FUNCTION employee_documents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'documents are never deleted; archive instead'; END IF;
      IF current_setting('peopleos.anonymise', true) = 'on' THEN RETURN NEW; END IF;
      IF OLD.status = 'ARCHIVED' THEN RAISE EXCEPTION 'an archived document cannot be changed'; END IF;
      IF (NEW.file_id, NEW.employee_id) IS DISTINCT FROM (OLD.file_id, OLD.employee_id) THEN RAISE EXCEPTION 'a document''s file cannot be replaced; upload a new one'; END IF;
      RETURN NEW;
    END $$`.execute(db);
  await sql`
    CREATE OR REPLACE FUNCTION leave_approvals_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'UPDATE' AND current_setting('peopleos.anonymise', true) = 'on'
        AND (NEW.request_id, NEW.step, NEW.kind, NEW.decision, NEW.decided_by, NEW.created_at)
          IS NOT DISTINCT FROM (OLD.request_id, OLD.step, OLD.kind, OLD.decision, OLD.decided_by, OLD.created_at) THEN
        RETURN NEW; -- only the note may be redacted
      END IF;
      RAISE EXCEPTION 'leave approval decisions cannot be changed or deleted' USING ERRCODE = 'check_violation';
    END $$`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE OR REPLACE FUNCTION leave_approvals_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'leave approval decisions cannot be changed or deleted' USING ERRCODE = 'check_violation';
    END $$`.execute(db);
  await sql`
    CREATE OR REPLACE FUNCTION employee_documents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'documents are never deleted; archive instead'; END IF;
      IF OLD.status = 'ARCHIVED' THEN RAISE EXCEPTION 'an archived document cannot be changed'; END IF;
      IF (NEW.file_id, NEW.employee_id) IS DISTINCT FROM (OLD.file_id, OLD.employee_id) THEN RAISE EXCEPTION 'a document''s file cannot be replaced; upload a new one'; END IF;
      RETURN NEW;
    END $$`.execute(db);
  await sql`DROP TABLE IF EXISTS anonymisation_requests`.execute(db);
  await sql`ALTER TABLE stored_files DROP COLUMN IF EXISTS removed_at`.execute(db);
  await sql`ALTER TABLE employees DROP COLUMN IF EXISTS anonymised_at`.execute(db);
  await sql`ALTER TABLE companies DROP COLUMN IF EXISTS personal_data_retention_years`.execute(db);
}
