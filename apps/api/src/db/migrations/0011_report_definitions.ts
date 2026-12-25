import { sql, type Kysely } from 'kysely';

/**
 * Saved report-builder definitions. A definition holds column keys and filter values only, never
 * SQL or data; running one re-checks the runner's permissions every time.
 * Rollback: `down` drops the table (saved definitions are lost; no business data is affected).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE report_definitions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
      source text NOT NULL CHECK (source IN ('employees','leave','training')),
      definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
      shared boolean NOT NULL DEFAULT false,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, created_by, name)
    )`.execute(db);
  await sql`CREATE INDEX report_definitions_company_idx ON report_definitions(company_id, shared)`.execute(db);
  await sql`CREATE TRIGGER report_definitions_updated_at BEFORE UPDATE ON report_definitions FOR EACH ROW EXECUTE FUNCTION set_updated_at()`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS report_definitions`.execute(db);
}
