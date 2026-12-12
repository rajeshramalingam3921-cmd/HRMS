import { sql, type Kysely } from 'kysely';

/**
 * Full-and-final settlement statements for leavers.
 *
 * A statement holds computed lines (salary for days worked not covered by payroll, leave
 * encashment) with their inputs, plus manual lines (gratuity, bonus, recoveries, TDS).
 * Draft → submitted → approved by a different person → marked paid. PeopleOS moves no money;
 * "paid" records a payment reference entered by a person.
 *
 * Database guards: lines can change only while the statement is a draft; an approved or paid
 * statement's amounts can never change, and statements are never deleted (cancel instead).
 *
 * Additive only. Rollback: `down` drops both tables and their guard functions, losing every
 * settlement statement. Back up first anywhere that holds real data.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE final_settlements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      employee_id uuid NOT NULL,
      last_working_day date NOT NULL,
      status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','PAID','CANCELLED')),
      inputs jsonb NOT NULL DEFAULT '{}',
      earnings_paise bigint NOT NULL DEFAULT 0,
      deductions_paise bigint NOT NULL DEFAULT 0,
      net_paise bigint NOT NULL DEFAULT 0,
      warnings jsonb NOT NULL DEFAULT '[]',
      notes text CHECK (length(notes) <= 1000),
      created_by uuid REFERENCES users(id),
      submitted_by uuid REFERENCES users(id),
      submitted_at timestamptz,
      approved_by uuid REFERENCES users(id),
      approved_at timestamptz,
      return_note text CHECK (length(return_note) <= 500),
      paid_by uuid REFERENCES users(id),
      paid_at timestamptz,
      payment_reference text CHECK (length(payment_reference) <= 120),
      cancelled_by uuid REFERENCES users(id),
      cancel_reason text CHECK (length(cancel_reason) <= 500),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE RESTRICT,
      CHECK (status NOT IN ('APPROVED','PAID') OR (approved_by IS NOT NULL AND submitted_by IS NOT NULL)),
      CHECK (approved_by IS NULL OR approved_by IS DISTINCT FROM submitted_by),
      CHECK (status <> 'PAID' OR (paid_by IS NOT NULL AND payment_reference IS NOT NULL)),
      CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL)
    )`.execute(db);
  await sql`CREATE UNIQUE INDEX final_settlements_live_uq ON final_settlements(company_id, employee_id) WHERE status <> 'CANCELLED'`.execute(db);

  await sql`
    CREATE TABLE final_settlement_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      settlement_id uuid NOT NULL,
      seq integer NOT NULL,
      kind text NOT NULL CHECK (kind IN ('EARNING','DEDUCTION')),
      code text NOT NULL CHECK (code ~ '^[A-Z0-9_]{1,16}$'),
      label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
      amount_paise bigint NOT NULL CHECK (amount_paise >= 0),
      source text NOT NULL CHECK (source IN ('COMPUTED','MANUAL')),
      basis jsonb NOT NULL DEFAULT '{}',
      created_by uuid REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, settlement_id) REFERENCES final_settlements(company_id, id) ON DELETE CASCADE
    )`.execute(db);
  await sql`CREATE INDEX final_settlement_lines_idx ON final_settlement_lines(settlement_id, seq)`.execute(db);

  await sql`
    CREATE FUNCTION final_settlement_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE st text;
    BEGIN
      SELECT status INTO st FROM final_settlements WHERE id = COALESCE(NEW.settlement_id, OLD.settlement_id);
      IF st IS DISTINCT FROM 'DRAFT' THEN
        RAISE EXCEPTION 'settlement is %; its lines cannot be changed', lower(coalesce(st, 'missing'));
      END IF;
      RETURN COALESCE(NEW, OLD);
    END $$`.execute(db);
  await sql`CREATE TRIGGER final_settlement_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON final_settlement_lines FOR EACH ROW EXECUTE FUNCTION final_settlement_line_guard()`.execute(db);
  await sql`
    CREATE FUNCTION final_settlement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'settlements are never deleted; cancel instead'; END IF;
      IF OLD.status IN ('PAID','CANCELLED') THEN RAISE EXCEPTION 'settlement is % and cannot be changed', lower(OLD.status); END IF;
      IF OLD.status = 'APPROVED' AND ((NEW.earnings_paise, NEW.deductions_paise, NEW.net_paise, NEW.employee_id, NEW.last_working_day, NEW.inputs)
         IS DISTINCT FROM (OLD.earnings_paise, OLD.deductions_paise, OLD.net_paise, OLD.employee_id, OLD.last_working_day, OLD.inputs)
         OR NEW.status NOT IN ('APPROVED','PAID')) THEN
        RAISE EXCEPTION 'an approved settlement can only be marked paid';
      END IF;
      RETURN NEW;
    END $$`.execute(db);
  await sql`CREATE TRIGGER final_settlements_guard BEFORE UPDATE OR DELETE ON final_settlements FOR EACH ROW EXECUTE FUNCTION final_settlement_guard()`.execute(db);
  await sql`CREATE TRIGGER final_settlements_updated_at BEFORE UPDATE ON final_settlements FOR EACH ROW EXECUTE FUNCTION set_updated_at()`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS final_settlement_lines CASCADE`.execute(db);
  await sql`DROP TABLE IF EXISTS final_settlements CASCADE`.execute(db);
  await sql`DROP FUNCTION IF EXISTS final_settlement_line_guard()`.execute(db);
  await sql`DROP FUNCTION IF EXISTS final_settlement_guard()`.execute(db);
}
