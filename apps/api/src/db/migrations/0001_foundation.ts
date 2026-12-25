import { sql, type Kysely } from 'kysely';

/**
 * Foundation schema: tenants (companies), org structure, users, sessions,
 * employees, employment events and an append-only audit log.
 *
 * Tenant integrity is enforced in the database, not just in application
 * code: every child row carries company_id, and composite foreign keys
 * (company_id, x_id) → x(company_id, id) make cross-tenant references
 * impossible.
 *
 * Rollback: `down` drops everything this migration created. It is
 * destructive. Run it only on non-production databases or after a verified
 * backup.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE EXTENSION IF NOT EXISTS citext`.execute(db);

  await sql`
    CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
    BEGIN NEW.updated_at = now(); RETURN NEW; END; $$ LANGUAGE plpgsql
  `.execute(db);

  await sql`
    CREATE TABLE companies (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
      legal_name text,
      code text NOT NULL UNIQUE CHECK (code ~ '^[A-Za-z0-9_-]{2,30}$'),
      country_code char(2) NOT NULL DEFAULT 'IN',
      timezone text NOT NULL DEFAULT 'Asia/Kolkata',
      currency char(3) NOT NULL DEFAULT 'INR',
      is_demo boolean NOT NULL DEFAULT false,
      status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`.execute(db);

  await sql`
    CREATE TABLE branches (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      name text NOT NULL,
      code text NOT NULL,
      city text,
      state text,
      country_code char(2) NOT NULL DEFAULT 'IN',
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      UNIQUE (company_id, code)
    )`.execute(db);

  await sql`
    CREATE TABLE departments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      name text NOT NULL,
      code text NOT NULL,
      parent_id uuid,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      UNIQUE (company_id, code),
      CHECK (parent_id IS NULL OR parent_id <> id),
      FOREIGN KEY (company_id, parent_id) REFERENCES departments(company_id, id) ON DELETE RESTRICT
    )`.execute(db);

  await sql`
    CREATE TABLE designations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      title text NOT NULL,
      level integer CHECK (level BETWEEN 0 AND 50),
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      UNIQUE (company_id, title)
    )`.execute(db);

  await sql`
    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email citext NOT NULL UNIQUE,
      password_hash text NOT NULL,
      full_name text NOT NULL,
      is_super_admin boolean NOT NULL DEFAULT false,
      status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
      failed_login_count integer NOT NULL DEFAULT 0,
      locked_until timestamptz,
      mfa_enabled boolean NOT NULL DEFAULT false,
      last_login_at timestamptz,
      password_changed_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`.execute(db);

  await sql`
    CREATE TABLE company_memberships (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      role text NOT NULL CHECK (role IN ('SUPER_ADMIN','COMPANY_ADMIN','HR_ADMIN','HR_EXECUTIVE','PAYROLL_MANAGER',
        'DEPARTMENT_MANAGER','TEAM_LEADER','EMPLOYEE','RECRUITER','AUDITOR')),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (user_id, company_id)
    )`.execute(db);
  await sql`CREATE INDEX company_memberships_company_idx ON company_memberships(company_id)`.execute(db);

  await sql`
    CREATE TABLE sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      token_hash text NOT NULL UNIQUE,
      csrf_token text NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      active_company_id uuid REFERENCES companies(id) ON DELETE SET NULL,
      ip text,
      user_agent text,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz
    )`.execute(db);
  await sql`CREATE INDEX sessions_user_idx ON sessions(user_id)`.execute(db);

  await sql`
    CREATE TABLE employees (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      employee_code text NOT NULL,
      user_id uuid UNIQUE REFERENCES users(id) ON DELETE SET NULL,
      first_name text NOT NULL,
      last_name text NOT NULL DEFAULT '',
      work_email citext,
      work_phone text,
      branch_id uuid,
      department_id uuid,
      designation_id uuid,
      manager_id uuid,
      employment_type text NOT NULL CHECK (employment_type IN ('FULL_TIME','PART_TIME','CONTRACT','INTERN','CONSULTANT')),
      status text NOT NULL CHECK (status IN ('ACTIVE','PROBATION','NOTICE_PERIOD','INACTIVE','EXITED')),
      date_of_joining date NOT NULL,
      probation_end_date date,
      confirmation_date date,
      exit_date date,
      exit_reason text,
      personal_email citext,
      personal_phone text,
      date_of_birth date,
      gender text CHECK (gender IN ('FEMALE','MALE','NON_BINARY','UNDISCLOSED')),
      address_line text,
      city text,
      state text,
      postal_code text,
      version integer NOT NULL DEFAULT 1,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      UNIQUE (company_id, employee_code),
      CHECK (exit_date IS NULL OR exit_date >= date_of_joining),
      CHECK (status <> 'EXITED' OR exit_date IS NOT NULL),
      CHECK (manager_id IS NULL OR manager_id <> id),
      FOREIGN KEY (company_id, branch_id) REFERENCES branches(company_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (company_id, designation_id) REFERENCES designations(company_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (company_id, manager_id) REFERENCES employees(company_id, id) ON DELETE RESTRICT
    )`.execute(db);
  await sql`CREATE UNIQUE INDEX employees_company_work_email_uq ON employees(company_id, work_email) WHERE work_email IS NOT NULL`.execute(db);
  await sql`CREATE INDEX employees_company_department_idx ON employees(company_id, department_id)`.execute(db);
  await sql`CREATE INDEX employees_company_branch_idx ON employees(company_id, branch_id)`.execute(db);
  await sql`CREATE INDEX employees_company_manager_idx ON employees(company_id, manager_id)`.execute(db);
  await sql`CREATE INDEX employees_company_status_idx ON employees(company_id, status)`.execute(db);
  await sql`CREATE INDEX employees_company_name_idx ON employees(company_id, lower(first_name || ' ' || last_name))`.execute(db);

  await sql`
    CREATE TABLE emergency_contacts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      name text NOT NULL,
      relationship text NOT NULL,
      phone text NOT NULL,
      sort_order integer NOT NULL DEFAULT 0,
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE CASCADE
    )`.execute(db);
  await sql`CREATE INDEX emergency_contacts_employee_idx ON emergency_contacts(employee_id)`.execute(db);

  await sql`
    CREATE TABLE employment_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      event_type text NOT NULL,
      effective_date date NOT NULL,
      details jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE CASCADE
    )`.execute(db);
  await sql`CREATE INDEX employment_events_employee_idx ON employment_events(employee_id, effective_date DESC)`.execute(db);

  await sql`
    CREATE TABLE audit_logs (
      id bigserial PRIMARY KEY,
      company_id uuid REFERENCES companies(id) ON DELETE RESTRICT,
      actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      action text NOT NULL,
      entity_type text NOT NULL,
      entity_id text,
      changed_fields text[] NOT NULL DEFAULT '{}',
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      ip text,
      user_agent text,
      created_at timestamptz NOT NULL DEFAULT now()
    )`.execute(db);
  await sql`CREATE INDEX audit_logs_company_created_idx ON audit_logs(company_id, created_at DESC)`.execute(db);
  await sql`CREATE INDEX audit_logs_entity_idx ON audit_logs(entity_type, entity_id)`.execute(db);

  // Audit log is append-only.
  await sql`
    CREATE OR REPLACE FUNCTION audit_logs_immutable() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END; $$ LANGUAGE plpgsql
  `.execute(db);
  await sql`
    CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable()`.execute(db);

  for (const t of ['companies', 'branches', 'departments', 'designations', 'users', 'employees']) {
    await sql`CREATE TRIGGER ${sql.raw(`${t}_updated_at`)} BEFORE UPDATE ON ${sql.table(t)}
      FOR EACH ROW EXECUTE FUNCTION set_updated_at()`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const t of [
    'audit_logs', 'employment_events', 'emergency_contacts', 'employees', 'sessions',
    'company_memberships', 'users', 'designations', 'departments', 'branches', 'companies',
  ]) {
    await sql`DROP TABLE IF EXISTS ${sql.table(t)} CASCADE`.execute(db);
  }
  await sql`DROP FUNCTION IF EXISTS audit_logs_immutable()`.execute(db);
  await sql`DROP FUNCTION IF EXISTS set_updated_at()`.execute(db);
}
