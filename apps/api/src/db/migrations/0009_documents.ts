import { sql, type Kysely } from 'kysely';

/**
 * Documents: encrypted file storage metadata, employee documents and certificate attachments.
 *
 * File bytes live in FILE_STORAGE_DIR (encrypted with DATA_ENCRYPTION_KEY), not in the database.
 * Documents are archived, never deleted. `certifications` gains one nullable column.
 * Rollback: `down` drops the new column and tables. Files already written to FILE_STORAGE_DIR
 * are not touched; delete that directory separately if the data must go.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE stored_files (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      storage_key text NOT NULL UNIQUE CHECK (storage_key ~ '^[a-f0-9]{48}$'),
      original_name text NOT NULL CHECK (length(original_name) BETWEEN 1 AND 120),
      content_type text NOT NULL CHECK (content_type IN ('application/pdf','image/png','image/jpeg')),
      size_bytes integer NOT NULL CHECK (size_bytes > 0),
      sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
      uploaded_by uuid REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id)
    )`.execute(db);

  await sql`
    CREATE TABLE employee_documents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      employee_id uuid NOT NULL,
      file_id uuid NOT NULL,
      category text NOT NULL CHECK (category IN ('ID_PROOF','ADDRESS_PROOF','EDUCATION','EXPERIENCE','CONTRACT','OFFER_LETTER','TAX_PROOF','MEDICAL','OTHER')),
      title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
      expires_on date,
      status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
      uploaded_by uuid REFERENCES users(id),
      archived_by uuid REFERENCES users(id),
      archived_at timestamptz,
      archive_reason text CHECK (length(archive_reason) <= 300),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (company_id, file_id) REFERENCES stored_files(company_id, id) ON DELETE RESTRICT,
      CHECK (status = 'ACTIVE' OR (archived_by IS NOT NULL AND archived_at IS NOT NULL AND archive_reason IS NOT NULL))
    )`.execute(db);
  await sql`CREATE INDEX employee_documents_emp_idx ON employee_documents(employee_id, status)`.execute(db);
  await sql`
    CREATE FUNCTION employee_documents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'documents are never deleted; archive instead'; END IF;
      IF OLD.status = 'ARCHIVED' THEN RAISE EXCEPTION 'an archived document cannot be changed'; END IF;
      IF (NEW.file_id, NEW.employee_id) IS DISTINCT FROM (OLD.file_id, OLD.employee_id) THEN RAISE EXCEPTION 'a document''s file cannot be replaced; upload a new one'; END IF;
      RETURN NEW;
    END $$`.execute(db);
  await sql`CREATE TRIGGER employee_documents_guard BEFORE UPDATE OR DELETE ON employee_documents FOR EACH ROW EXECUTE FUNCTION employee_documents_guard()`.execute(db);

  await sql`ALTER TABLE certifications ADD COLUMN file_id uuid`.execute(db);
  await sql`ALTER TABLE certifications ADD CONSTRAINT certifications_file_fk FOREIGN KEY (company_id, file_id) REFERENCES stored_files(company_id, id) ON DELETE RESTRICT`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE certifications DROP CONSTRAINT IF EXISTS certifications_file_fk`.execute(db);
  await sql`ALTER TABLE certifications DROP COLUMN IF EXISTS file_id`.execute(db);
  await sql`DROP TABLE IF EXISTS employee_documents CASCADE`.execute(db);
  await sql`DROP FUNCTION IF EXISTS employee_documents_guard()`.execute(db);
  await sql`DROP TABLE IF EXISTS stored_files CASCADE`.execute(db);
}
