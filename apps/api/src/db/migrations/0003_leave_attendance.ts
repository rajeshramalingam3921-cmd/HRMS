import { sql, type Kysely } from 'kysely';

/**
 * Phase 3: holidays, work week, leave types, leave ledger (append-only), leave requests,
 * shifts, attendance records and regularization requests.
 * Additive. `down` drops all leave and attendance data.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE EXTENSION IF NOT EXISTS btree_gist`.execute(db);

  // 0 = Sunday … 6 = Saturday
  await sql`ALTER TABLE companies ADD COLUMN weekly_off_days smallint[] NOT NULL DEFAULT '{0,6}'`.execute(db);

  await sql`
    CREATE TABLE holidays (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      branch_id uuid,
      date date NOT NULL,
      name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
      is_optional boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, branch_id) REFERENCES branches(company_id, id) ON DELETE CASCADE
    )`.execute(db);
  await sql`CREATE UNIQUE INDEX holidays_uq ON holidays(company_id, date, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'))`.execute(db);

  await sql`
    CREATE TABLE leave_types (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{1,12}$'),
      name text NOT NULL,
      is_paid boolean NOT NULL DEFAULT true,
      annual_entitlement numeric(5,1) NOT NULL DEFAULT 0 CHECK (annual_entitlement BETWEEN 0 AND 366),
      accrual text NOT NULL DEFAULT 'ANNUAL' CHECK (accrual IN ('ANNUAL','MONTHLY','NONE')),
      carry_forward_max numeric(5,1) NOT NULL DEFAULT 0 CHECK (carry_forward_max >= 0),
      allow_half_day boolean NOT NULL DEFAULT true,
      allow_negative boolean NOT NULL DEFAULT false,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      UNIQUE (company_id, code)
    )`.execute(db);

  await sql`
    CREATE TABLE leave_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      leave_type_id uuid NOT NULL,
      start_date date NOT NULL,
      end_date date NOT NULL,
      half_day text CHECK (half_day IN ('FIRST_HALF','SECOND_HALF')),
      days numeric(5,1) NOT NULL CHECK (days > 0),
      reason text,
      status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
      requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
      decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
      decided_at timestamptz,
      decision_note text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (end_date >= start_date),
      CHECK (half_day IS NULL OR start_date = end_date),
      CHECK (extract(year FROM start_date) = extract(year FROM end_date)),
      UNIQUE (company_id, id),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE CASCADE,
      FOREIGN KEY (company_id, leave_type_id) REFERENCES leave_types(company_id, id) ON DELETE RESTRICT,
      -- No two active requests may overlap for the same employee.
      EXCLUDE USING gist (employee_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
        WHERE (status IN ('PENDING','APPROVED'))
    )`.execute(db);
  await sql`CREATE INDEX leave_requests_company_status_idx ON leave_requests(company_id, status, start_date)`.execute(db);
  await sql`CREATE INDEX leave_requests_employee_idx ON leave_requests(employee_id, start_date)`.execute(db);

  await sql`
    CREATE TABLE leave_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      leave_type_id uuid NOT NULL,
      year integer NOT NULL CHECK (year BETWEEN 2000 AND 2200),
      kind text NOT NULL CHECK (kind IN ('GRANT','ACCRUAL','CARRY_FORWARD','LAPSE','ADJUSTMENT','APPLICATION','CANCELLATION')),
      period text,
      amount numeric(7,2) NOT NULL CHECK (amount <> 0),
      request_id uuid,
      note text,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE CASCADE,
      FOREIGN KEY (company_id, leave_type_id) REFERENCES leave_types(company_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (company_id, request_id) REFERENCES leave_requests(company_id, id) ON DELETE RESTRICT
    )`.execute(db);
  await sql`CREATE INDEX leave_ledger_balance_idx ON leave_ledger(employee_id, leave_type_id, year)`.execute(db);
  // Makes scheduled credits idempotent: one entry per employee, type, kind and period.
  await sql`CREATE UNIQUE INDEX leave_ledger_period_uq ON leave_ledger(employee_id, leave_type_id, kind, period)
    WHERE kind IN ('GRANT','ACCRUAL','CARRY_FORWARD','LAPSE')`.execute(db);
  await sql`CREATE UNIQUE INDEX leave_ledger_request_uq ON leave_ledger(request_id, kind) WHERE request_id IS NOT NULL`.execute(db);
  await sql`
    CREATE OR REPLACE FUNCTION leave_ledger_immutable() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'leave_ledger is append-only; post a correcting entry instead'; END; $$ LANGUAGE plpgsql`.execute(db);
  await sql`CREATE TRIGGER leave_ledger_no_update BEFORE UPDATE OR DELETE ON leave_ledger
    FOR EACH ROW EXECUTE FUNCTION leave_ledger_immutable()`.execute(db);

  await sql`
    CREATE TABLE shifts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      name text NOT NULL,
      start_time time NOT NULL,
      end_time time NOT NULL,
      grace_minutes integer NOT NULL DEFAULT 10 CHECK (grace_minutes BETWEEN 0 AND 240),
      half_day_minutes integer NOT NULL DEFAULT 240 CHECK (half_day_minutes > 0),
      full_day_minutes integer NOT NULL DEFAULT 480 CHECK (full_day_minutes >= half_day_minutes),
      is_default boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      UNIQUE (company_id, name)
    )`.execute(db);
  await sql`CREATE UNIQUE INDEX shifts_one_default ON shifts(company_id) WHERE is_default`.execute(db);
  await sql`ALTER TABLE employees ADD COLUMN shift_id uuid,
    ADD FOREIGN KEY (company_id, shift_id) REFERENCES shifts(company_id, id) ON DELETE RESTRICT`.execute(db);

  await sql`
    CREATE TABLE attendance_records (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      date date NOT NULL,
      check_in timestamptz,
      check_out timestamptz,
      source text NOT NULL DEFAULT 'WEB' CHECK (source IN ('WEB','MANUAL','DEVICE')),
      check_in_ip text,
      check_out_ip text,
      worked_minutes integer NOT NULL DEFAULT 0,
      late_minutes integer NOT NULL DEFAULT 0,
      early_leave_minutes integer NOT NULL DEFAULT 0,
      overtime_minutes integer NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'IN_PROGRESS' CHECK (status IN ('IN_PROGRESS','PRESENT','HALF_DAY','ABSENT')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (employee_id, date),
      CHECK (check_out IS NULL OR check_in IS NULL OR check_out > check_in),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE CASCADE
    )`.execute(db);
  await sql`CREATE INDEX attendance_company_date_idx ON attendance_records(company_id, date)`.execute(db);

  await sql`
    CREATE TABLE attendance_regularizations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      date date NOT NULL,
      check_in timestamptz NOT NULL,
      check_out timestamptz NOT NULL,
      reason text NOT NULL,
      status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
      requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
      decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
      decided_at timestamptz,
      decision_note text,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (check_out > check_in),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE CASCADE
    )`.execute(db);
  await sql`CREATE UNIQUE INDEX attendance_reg_pending_uq ON attendance_regularizations(employee_id, date) WHERE status = 'PENDING'`.execute(db);

  for (const t of ['leave_types', 'leave_requests', 'shifts', 'attendance_records']) {
    await sql`CREATE TRIGGER ${sql.raw(`${t}_updated_at`)} BEFORE UPDATE ON ${sql.table(t)} FOR EACH ROW EXECUTE FUNCTION set_updated_at()`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const t of ['attendance_regularizations', 'attendance_records', 'leave_ledger', 'leave_requests', 'leave_types', 'holidays']) {
    await sql`DROP TABLE IF EXISTS ${sql.table(t)} CASCADE`.execute(db);
  }
  await sql`ALTER TABLE employees DROP COLUMN IF EXISTS shift_id`.execute(db);
  await sql`DROP TABLE IF EXISTS shifts CASCADE`.execute(db);
  await sql`DROP FUNCTION IF EXISTS leave_ledger_immutable()`.execute(db);
  await sql`ALTER TABLE companies DROP COLUMN IF EXISTS weekly_off_days`.execute(db);
}
