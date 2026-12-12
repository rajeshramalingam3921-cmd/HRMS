import { sql, type Kysely } from 'kysely';

/**
 * Income tax (TDS) worksheet.
 *
 * - income_tax_rule_sets: slab tables, standard deduction, rebate and cess for one financial
 *   year and regime. Entered by the company and attested against an official source by a
 *   second person; nothing is hard-coded in the application.
 * - tax_declarations: an employee's regime choice and declared deductions for a financial
 *   year, verified (or rejected) by payroll staff.
 *
 * Additive only; no existing table changes. TDS suggestions become ordinary payroll
 * adjustments, so the payroll ledger is unchanged.
 * Rollback: `down` drops both tables (rule sets and every declaration). Adjustments already
 * created from suggestions stay in payroll, as they are part of the payroll record.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE income_tax_rule_sets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
      regime text NOT NULL CHECK (regime IN ('OLD','NEW')),
      is_default boolean NOT NULL DEFAULT false,
      params jsonb NOT NULL,
      source_reference text CHECK (length(source_reference) <= 500),
      verification_status text NOT NULL DEFAULT 'UNVERIFIED' CHECK (verification_status IN ('UNVERIFIED','VERIFIED')),
      verified_by uuid REFERENCES users(id),
      verified_at timestamptz,
      notes text CHECK (length(notes) <= 500),
      created_by uuid REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      CONSTRAINT tax_rule_sets_fy_regime_key UNIQUE (company_id, financial_year, regime),
      CHECK (verification_status = 'UNVERIFIED' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND source_reference IS NOT NULL)),
      CHECK (verified_by IS NULL OR verified_by IS DISTINCT FROM created_by)
    )`.execute(db);
  await sql`CREATE UNIQUE INDEX tax_rule_sets_default_uq ON income_tax_rule_sets(company_id, financial_year) WHERE is_default`.execute(db);

  await sql`
    CREATE TABLE tax_declarations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      employee_id uuid NOT NULL,
      financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
      regime text NOT NULL CHECK (regime IN ('OLD','NEW')),
      deductions jsonb NOT NULL DEFAULT '[]',
      other_income_paise bigint NOT NULL DEFAULT 0 CHECK (other_income_paise >= 0),
      previous_employer_income_paise bigint NOT NULL DEFAULT 0 CHECK (previous_employer_income_paise >= 0),
      previous_employer_tds_paise bigint NOT NULL DEFAULT 0 CHECK (previous_employer_tds_paise >= 0),
      status text NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','VERIFIED','REJECTED')),
      submitted_by uuid REFERENCES users(id),
      submitted_at timestamptz NOT NULL DEFAULT now(),
      reviewed_by uuid REFERENCES users(id),
      reviewed_at timestamptz,
      review_note text CHECK (length(review_note) <= 500),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      CONSTRAINT tax_declarations_employee_fy_key UNIQUE (company_id, employee_id, financial_year),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE RESTRICT,
      CHECK (status = 'SUBMITTED' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
      CHECK (status <> 'REJECTED' OR review_note IS NOT NULL)
    )`.execute(db);

  for (const t of ['income_tax_rule_sets', 'tax_declarations']) {
    await sql`CREATE TRIGGER ${sql.raw(`${t}_updated_at`)} BEFORE UPDATE ON ${sql.table(t)} FOR EACH ROW EXECUTE FUNCTION set_updated_at()`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const t of ['tax_declarations', 'income_tax_rule_sets']) {
    await sql`DROP TABLE IF EXISTS ${sql.table(t)} CASCADE`.execute(db);
  }
}
