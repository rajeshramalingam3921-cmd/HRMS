import { sql, type Kysely } from 'kysely';

/**
 * Learning automation: recertification and rule-based course assignment.
 *
 * - courses.auto_recertify / recert_lead_days: opt-in per course (off for existing courses, so
 *   nothing changes until HR turns it on). Needs a validity period.
 * - course_assignment_rules: assign a course to employees matching department / branch /
 *   designation / employment type, either new joiners (joined on or after effective_from) or everyone.
 *   Rules are deactivated, never deleted, because enrollments point at them.
 * - course_enrollments.auto_reason / rule_id: why the system created an enrollment.
 * - learning_automation_runs: one row per run (scheduled or manual) with what it created.
 *
 * Rollback: `down` drops the new tables and columns. Enrollments the automation created stay,
 * as ordinary assigned enrollments without the reason. Back up first.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE courses
    ADD COLUMN auto_recertify boolean NOT NULL DEFAULT false,
    ADD COLUMN recert_lead_days smallint NOT NULL DEFAULT 30 CHECK (recert_lead_days BETWEEN 0 AND 180),
    ADD CONSTRAINT courses_recert_needs_validity CHECK (NOT auto_recertify OR validity_months IS NOT NULL)`.execute(db);

  await sql`
    CREATE TABLE course_assignment_rules (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      course_id uuid NOT NULL,
      applies_to text NOT NULL CHECK (applies_to IN ('NEW_JOINERS','EVERYONE')),
      effective_from date NOT NULL,
      department_id uuid,
      branch_id uuid,
      designation_id uuid,
      employment_type text CHECK (employment_type IN ('FULL_TIME','PART_TIME','CONTRACT','INTERN','CONSULTANT')),
      due_days smallint NOT NULL DEFAULT 30 CHECK (due_days BETWEEN 1 AND 365),
      is_active boolean NOT NULL DEFAULT true,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      FOREIGN KEY (company_id, course_id) REFERENCES courses(company_id, id),
      FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id),
      FOREIGN KEY (company_id, branch_id) REFERENCES branches(company_id, id),
      FOREIGN KEY (company_id, designation_id) REFERENCES designations(company_id, id)
    )`.execute(db);
  await sql`CREATE TRIGGER course_assignment_rules_updated_at BEFORE UPDATE ON course_assignment_rules FOR EACH ROW EXECUTE FUNCTION set_updated_at()`.execute(db);
  await sql`CREATE FUNCTION course_assignment_rules_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'assignment rules are deactivated, not deleted' USING ERRCODE = 'check_violation'; END $$`.execute(db);
  await sql`CREATE TRIGGER course_assignment_rules_no_delete BEFORE DELETE ON course_assignment_rules
    FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION course_assignment_rules_no_delete()`.execute(db);

  await sql`ALTER TABLE course_enrollments
    ADD COLUMN auto_reason text CHECK (auto_reason IN ('RECERTIFICATION','RULE')),
    ADD COLUMN rule_id uuid,
    ADD CONSTRAINT course_enrollments_rule_fk FOREIGN KEY (company_id, rule_id) REFERENCES course_assignment_rules(company_id, id),
    ADD CONSTRAINT course_enrollments_rule_reason CHECK ((auto_reason = 'RULE') = (rule_id IS NOT NULL))`.execute(db);

  await sql`
    CREATE TABLE learning_automation_runs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      run_date date NOT NULL,
      trigger text NOT NULL CHECK (trigger IN ('SCHEDULED','MANUAL')),
      run_by uuid REFERENCES users(id) ON DELETE SET NULL,
      recertifications integer NOT NULL DEFAULT 0,
      rule_assignments integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    )`.execute(db);
  await sql`CREATE INDEX learning_automation_runs_company_idx ON learning_automation_runs(company_id, created_at DESC)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS learning_automation_runs`.execute(db);
  await sql`ALTER TABLE course_enrollments DROP CONSTRAINT IF EXISTS course_enrollments_rule_reason, DROP CONSTRAINT IF EXISTS course_enrollments_rule_fk,
    DROP COLUMN IF EXISTS rule_id, DROP COLUMN IF EXISTS auto_reason`.execute(db);
  await sql`DROP TABLE IF EXISTS course_assignment_rules`.execute(db);
  await sql`DROP FUNCTION IF EXISTS course_assignment_rules_no_delete()`.execute(db);
  await sql`ALTER TABLE courses DROP CONSTRAINT IF EXISTS courses_recert_needs_validity, DROP COLUMN IF EXISTS recert_lead_days, DROP COLUMN IF EXISTS auto_recertify`.execute(db);
}
