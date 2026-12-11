import { sql, type Kysely } from 'kysely';

/**
 * Phase 7: learning — course catalog, enrollments, employee certifications and skills.
 *
 * Additive only. Existing tables gain no columns.
 * Rollback: `down` drops the tables created here, and with them all learning records
 * (courses, enrollments and completion history, certifications, skills). Take a backup first
 * anywhere that holds real data.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE courses (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
      description text CHECK (length(description) <= 4000),
      category text NOT NULL CHECK (category IN ('COMPLIANCE','TECHNICAL','LEADERSHIP','SOFT_SKILLS','SAFETY','PRODUCT','ONBOARDING','OTHER')),
      delivery text NOT NULL CHECK (delivery IN ('ONLINE','CLASSROOM','VIRTUAL','EXTERNAL')),
      provider text CHECK (length(provider) <= 160),
      url text CHECK (url ~ '^https?://' AND length(url) <= 500),
      duration_hours numeric(6,2) CHECK (duration_hours > 0),
      is_mandatory boolean NOT NULL DEFAULT false,
      validity_months smallint CHECK (validity_months BETWEEN 1 AND 120),
      status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      CONSTRAINT courses_title_key UNIQUE (company_id, title)
    )`.execute(db);

  await sql`
    CREATE TABLE course_enrollments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      course_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      source text NOT NULL CHECK (source IN ('ASSIGNED','SELF')),
      assigned_by uuid REFERENCES users(id) ON DELETE SET NULL,
      due_date date,
      status text NOT NULL DEFAULT 'ASSIGNED' CHECK (status IN ('ASSIGNED','IN_PROGRESS','COMPLETED','CANCELLED')),
      started_at timestamptz,
      completed_at timestamptz,
      completion_note text CHECK (length(completion_note) <= 1000),
      completed_by uuid REFERENCES users(id) ON DELETE SET NULL,
      confirmed_by uuid REFERENCES users(id) ON DELETE SET NULL,
      confirmed_at timestamptz,
      cancelled_by uuid REFERENCES users(id) ON DELETE SET NULL,
      cancel_note text CHECK (length(cancel_note) <= 500),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, course_id) REFERENCES courses(company_id, id),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id),
      CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL)),
      CHECK (confirmed_by IS NULL OR status = 'COMPLETED'),
      CHECK (confirmed_by IS NULL OR completed_by IS NULL OR confirmed_by <> completed_by)
    )`.execute(db);
  // One live (not finished) enrollment per employee and course.
  await sql`CREATE UNIQUE INDEX enrollments_live_uq ON course_enrollments(course_id, employee_id) WHERE status IN ('ASSIGNED','IN_PROGRESS')`.execute(db);
  await sql`CREATE INDEX course_enrollments_employee_idx ON course_enrollments(company_id, employee_id)`.execute(db);

  await sql`
    CREATE TABLE certifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      employee_id uuid NOT NULL,
      name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
      issuer text NOT NULL CHECK (length(issuer) BETWEEN 1 AND 160),
      credential_id text CHECK (length(credential_id) <= 120),
      issued_on date NOT NULL,
      expires_on date CHECK (expires_on >= issued_on),
      status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','VERIFIED','REJECTED')),
      review_note text CHECK (length(review_note) <= 500),
      verified_by uuid REFERENCES users(id) ON DELETE SET NULL,
      verified_at timestamptz,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id),
      CHECK (status <> 'REJECTED' OR review_note IS NOT NULL)
    )`.execute(db);
  await sql`CREATE INDEX certifications_employee_idx ON certifications(company_id, employee_id)`.execute(db);

  await sql`
    CREATE TABLE skills (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      name citext NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
      category text CHECK (length(category) <= 80),
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      CONSTRAINT skills_name_key UNIQUE (company_id, name)
    )`.execute(db);

  await sql`
    CREATE TABLE employee_skills (
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      employee_id uuid NOT NULL,
      skill_id uuid NOT NULL,
      level smallint NOT NULL CHECK (level BETWEEN 1 AND 4),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (employee_id, skill_id),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id),
      FOREIGN KEY (company_id, skill_id) REFERENCES skills(company_id, id)
    )`.execute(db);

  for (const t of ['courses', 'course_enrollments', 'certifications']) {
    await sql`CREATE TRIGGER ${sql.raw(`${t}_updated_at`)} BEFORE UPDATE ON ${sql.table(t)} FOR EACH ROW EXECUTE FUNCTION set_updated_at()`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const t of ['employee_skills', 'skills', 'certifications', 'course_enrollments', 'courses']) {
    await sql`DROP TABLE IF EXISTS ${sql.table(t)} CASCADE`.execute(db);
  }
}
