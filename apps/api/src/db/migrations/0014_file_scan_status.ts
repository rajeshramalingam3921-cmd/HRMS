import { sql, type Kysely } from 'kysely';

/**
 * Virus-scan status of stored files. Infected uploads are never stored, so only CLEAN (scanned by
 * ClamAV) and NOT_SCANNED (no scanner configured) exist. Existing files become NOT_SCANNED, which is
 * true: they were stored before scanning existed.
 *
 * Rollback: `down` drops the two columns; files are untouched.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE stored_files
    ADD COLUMN scan_status text NOT NULL DEFAULT 'NOT_SCANNED' CHECK (scan_status IN ('CLEAN','NOT_SCANNED')),
    ADD COLUMN scanned_at timestamptz,
    ADD CONSTRAINT stored_files_scanned_at CHECK ((scan_status = 'CLEAN') = (scanned_at IS NOT NULL))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE stored_files DROP CONSTRAINT IF EXISTS stored_files_scanned_at, DROP COLUMN IF EXISTS scanned_at, DROP COLUMN IF EXISTS scan_status`.execute(db);
}
