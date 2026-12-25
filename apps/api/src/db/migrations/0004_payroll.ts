import { sql, type Kysely } from 'kysely';

/**
 * Phase 4: compensation and payroll.
 *
 * - Money is stored as integer paise (bigint). No floating point is used for money anywhere.
 * - Compensation revisions are effective-dated and append-only (a correction is a new revision).
 * - Statutory rules are data, not code: every rule carries a jurisdiction, an effective period,
 *   a source reference and a verification status. Nothing is pre-loaded by this migration.
 * - Payroll runs move DRAFT → CALCULATED → APPROVED → LOCKED. Database triggers refuse any change
 *   to the calculation of an APPROVED or LOCKED run, and any change at all to a LOCKED run.
 *
 * Additive. `down` drops all compensation and payroll data — take a backup first.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE salary_components (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      code text NOT NULL CHECK (code ~ '^[A-Z0-9_]{1,16}$'),
      name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
      kind text NOT NULL CHECK (kind IN ('EARNING','DEDUCTION')),
      is_pf_wage boolean NOT NULL DEFAULT false,
      is_taxable boolean NOT NULL DEFAULT true,
      prorate boolean NOT NULL DEFAULT true,
      sort_order integer NOT NULL DEFAULT 100,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      UNIQUE (company_id, code)
    )`.execute(db);

  await sql`
    CREATE TABLE compensation_revisions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      employee_id uuid NOT NULL,
      effective_from date NOT NULL,
      annual_ctc_paise bigint NOT NULL CHECK (annual_ctc_paise >= 0),
      reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 300),
      created_by uuid REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      UNIQUE (employee_id, effective_from),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE RESTRICT
    )`.execute(db);

  await sql`
    CREATE TABLE compensation_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      revision_id uuid NOT NULL,
      component_id uuid NOT NULL,
      monthly_paise bigint NOT NULL CHECK (monthly_paise >= 0),
      UNIQUE (revision_id, component_id),
      FOREIGN KEY (company_id, revision_id) REFERENCES compensation_revisions(company_id, id) ON DELETE CASCADE,
      FOREIGN KEY (company_id, component_id) REFERENCES salary_components(company_id, id) ON DELETE RESTRICT
    )`.execute(db);

  // Revisions and their lines are history: never updated or deleted.
  await sql`
    CREATE FUNCTION compensation_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'compensation history is append-only; add a new revision instead'; END $$`.execute(db);
  for (const t of ['compensation_revisions', 'compensation_lines']) {
    await sql`CREATE TRIGGER ${sql.raw(`${t}_immutable`)} BEFORE UPDATE OR DELETE ON ${sql.table(t)} FOR EACH ROW EXECUTE FUNCTION compensation_immutable()`.execute(db);
  }

  // Bank details: account number encrypted at rest (AES-256-GCM, application key).
  await sql`
    CREATE TABLE employee_payment_details (
      employee_id uuid PRIMARY KEY,
      company_id uuid NOT NULL,
      account_holder text NOT NULL CHECK (length(account_holder) BETWEEN 1 AND 120),
      account_number_enc text NOT NULL,
      account_last4 text NOT NULL CHECK (account_last4 ~ '^[0-9]{1,4}$'),
      ifsc text NOT NULL CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
      bank_name text,
      updated_by uuid REFERENCES users(id),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE CASCADE
    )`.execute(db);

  await sql`
    CREATE TABLE statutory_rules (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      kind text NOT NULL CHECK (kind IN ('PF','ESI','PT')),
      jurisdiction text NOT NULL CHECK (length(jurisdiction) BETWEEN 2 AND 60),
      effective_from date NOT NULL,
      effective_to date,
      params jsonb NOT NULL,
      source_reference text,
      verification_status text NOT NULL DEFAULT 'UNVERIFIED' CHECK (verification_status IN ('UNVERIFIED','VERIFIED')),
      verified_by uuid REFERENCES users(id),
      verified_at timestamptz,
      notes text,
      created_by uuid REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      CHECK (effective_to IS NULL OR effective_to >= effective_from),
      CHECK (verification_status = 'UNVERIFIED' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND source_reference IS NOT NULL))
    )`.execute(db);
  await sql`
    ALTER TABLE statutory_rules ADD CONSTRAINT statutory_rules_no_overlap EXCLUDE USING gist (
      company_id WITH =, kind WITH =, lower(jurisdiction) WITH =,
      daterange(effective_from, coalesce(effective_to, 'infinity'::date), '[]') WITH &&
    )`.execute(db);

  await sql`
    CREATE TABLE payroll_runs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      period text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
      status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','CALCULATED','APPROVED','LOCKED','CANCELLED')),
      -- ATTENDANCE: unpaid leave + unrecorded/absent working days; LEAVE_ONLY: unpaid leave only
      lop_source text NOT NULL DEFAULT 'LEAVE_ONLY' CHECK (lop_source IN ('ATTENDANCE','LEAVE_ONLY')),
      employee_count integer NOT NULL DEFAULT 0,
      gross_paise bigint NOT NULL DEFAULT 0,
      deductions_paise bigint NOT NULL DEFAULT 0,
      net_paise bigint NOT NULL DEFAULT 0,
      employer_paise bigint NOT NULL DEFAULT 0,
      uses_unverified_rules boolean NOT NULL DEFAULT false,
      warnings jsonb NOT NULL DEFAULT '[]',
      created_by uuid REFERENCES users(id),
      calculated_by uuid REFERENCES users(id),
      calculated_at timestamptz,
      approved_by uuid REFERENCES users(id),
      approved_at timestamptz,
      locked_by uuid REFERENCES users(id),
      locked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      CHECK (status NOT IN ('APPROVED','LOCKED') OR approved_by IS NOT NULL),
      CHECK (approved_by IS NULL OR approved_by IS DISTINCT FROM calculated_by)
    )`.execute(db);
  await sql`CREATE UNIQUE INDEX payroll_runs_period_uq ON payroll_runs(company_id, period) WHERE status <> 'CANCELLED'`.execute(db);

  await sql`
    CREATE TABLE payroll_adjustments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      run_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      kind text NOT NULL CHECK (kind IN ('EARNING','DEDUCTION')),
      code text NOT NULL CHECK (code ~ '^[A-Z0-9_]{1,16}$'),
      label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
      amount_paise bigint NOT NULL CHECK (amount_paise > 0),
      is_taxable boolean NOT NULL DEFAULT true,
      note text,
      created_by uuid REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, run_id) REFERENCES payroll_runs(company_id, id) ON DELETE CASCADE,
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE RESTRICT
    )`.execute(db);

  await sql`
    CREATE TABLE payroll_run_employees (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      run_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      revision_id uuid,
      days_in_period smallint NOT NULL,
      employed_days numeric(5,1) NOT NULL,
      lop_days numeric(5,1) NOT NULL,
      payable_days numeric(5,1) NOT NULL,
      gross_paise bigint NOT NULL,
      deductions_paise bigint NOT NULL,
      net_paise bigint NOT NULL,
      employer_paise bigint NOT NULL,
      warnings jsonb NOT NULL DEFAULT '[]',
      UNIQUE (company_id, id),
      UNIQUE (run_id, employee_id),
      FOREIGN KEY (company_id, run_id) REFERENCES payroll_runs(company_id, id) ON DELETE CASCADE,
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (company_id, revision_id) REFERENCES compensation_revisions(company_id, id)
    )`.execute(db);

  // The calculation ledger: one row per component per employee, with the basis that produced it.
  await sql`
    CREATE TABLE payroll_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      run_id uuid NOT NULL,
      run_employee_id uuid NOT NULL,
      seq smallint NOT NULL,
      kind text NOT NULL CHECK (kind IN ('EARNING','DEDUCTION','EMPLOYER')),
      code text NOT NULL,
      label text NOT NULL,
      amount_paise bigint NOT NULL CHECK (amount_paise >= 0),
      basis jsonb NOT NULL,
      FOREIGN KEY (company_id, run_id) REFERENCES payroll_runs(company_id, id) ON DELETE CASCADE,
      FOREIGN KEY (company_id, run_employee_id) REFERENCES payroll_run_employees(company_id, id) ON DELETE CASCADE
    )`.execute(db);
  await sql`CREATE INDEX payroll_lines_emp_idx ON payroll_lines(run_employee_id, seq)`.execute(db);

  // Finalized payroll cannot be changed silently — or at all — by any code path.
  await sql`
    CREATE FUNCTION payroll_child_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE st text;
    BEGIN
      SELECT status INTO st FROM payroll_runs WHERE id = COALESCE(NEW.run_id, OLD.run_id);
      IF st IN ('APPROVED','LOCKED') THEN
        RAISE EXCEPTION 'payroll run is %; its calculation cannot be changed', lower(st);
      END IF;
      RETURN COALESCE(NEW, OLD);
    END $$`.execute(db);
  for (const t of ['payroll_run_employees', 'payroll_lines', 'payroll_adjustments']) {
    await sql`CREATE TRIGGER ${sql.raw(`${t}_guard`)} BEFORE INSERT OR UPDATE OR DELETE ON ${sql.table(t)} FOR EACH ROW EXECUTE FUNCTION payroll_child_guard()`.execute(db);
  }
  await sql`
    CREATE FUNCTION payroll_run_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payroll runs are never deleted; cancel instead'; END IF;
      IF OLD.status = 'LOCKED' THEN RAISE EXCEPTION 'payroll run is locked and cannot be changed'; END IF;
      IF OLD.status = 'APPROVED' AND (NEW.gross_paise, NEW.deductions_paise, NEW.net_paise, NEW.employer_paise, NEW.employee_count, NEW.period)
         IS DISTINCT FROM (OLD.gross_paise, OLD.deductions_paise, OLD.net_paise, OLD.employer_paise, OLD.employee_count, OLD.period)
         OR NEW.lop_source IS DISTINCT FROM OLD.lop_source THEN
        RAISE EXCEPTION 'approved payroll totals cannot be changed';
      END IF;
      IF OLD.status = 'CANCELLED' THEN RAISE EXCEPTION 'cancelled payroll run cannot be changed'; END IF;
      RETURN NEW;
    END $$`.execute(db);
  await sql`CREATE TRIGGER payroll_runs_guard BEFORE UPDATE OR DELETE ON payroll_runs FOR EACH ROW EXECUTE FUNCTION payroll_run_guard()`.execute(db);

  for (const t of ['salary_components', 'statutory_rules', 'payroll_runs']) {
    await sql`CREATE TRIGGER ${sql.raw(`${t}_updated_at`)} BEFORE UPDATE ON ${sql.table(t)} FOR EACH ROW EXECUTE FUNCTION set_updated_at()`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const t of ['payroll_lines', 'payroll_run_employees', 'payroll_adjustments', 'payroll_runs', 'statutory_rules',
    'employee_payment_details', 'compensation_lines', 'compensation_revisions', 'salary_components']) {
    await sql`DROP TABLE IF EXISTS ${sql.table(t)} CASCADE`.execute(db);
  }
  for (const f of ['payroll_run_guard', 'payroll_child_guard', 'compensation_immutable']) {
    await sql`DROP FUNCTION IF EXISTS ${sql.raw(f)}()`.execute(db);
  }
}
