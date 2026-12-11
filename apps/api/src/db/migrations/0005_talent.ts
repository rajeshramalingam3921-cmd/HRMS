import { sql, type Kysely } from 'kysely';

/**
 * Phase 5: recruitment (requisitions, candidates, stage history, interviews, offers),
 * onboarding/offboarding checklists, performance (cycles, goals, reviews),
 * HR helpdesk (tickets, comments), announcements and a versioned policy library.
 *
 * Additive only. Existing tables gain no columns.
 * Rollback: `down` drops every table created here, and with them all Phase 5 data.
 * Employees created by "hire" stay (they are ordinary employee records), as do their
 * employment_events rows. Take a backup before rolling back anywhere that holds real data.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // ---------------------------------------------------------------- Recruitment
  await sql`
    CREATE TABLE job_requisitions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
      department_id uuid,
      branch_id uuid,
      designation_id uuid,
      openings smallint NOT NULL DEFAULT 1 CHECK (openings BETWEEN 1 AND 500),
      employment_type text NOT NULL CHECK (employment_type IN ('FULL_TIME','PART_TIME','CONTRACT','INTERN','CONSULTANT')),
      description text NOT NULL DEFAULT '' CHECK (length(description) <= 8000),
      status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PENDING_APPROVAL','OPEN','ON_HOLD','CLOSED','REJECTED')),
      requested_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
      decided_at timestamptz,
      decision_note text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      CHECK (decided_by IS NULL OR decided_by <> requested_by),
      FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id),
      FOREIGN KEY (company_id, branch_id) REFERENCES branches(company_id, id),
      FOREIGN KEY (company_id, designation_id) REFERENCES designations(company_id, id)
    )`.execute(db);
  await sql`CREATE INDEX job_requisitions_company_status_idx ON job_requisitions(company_id, status)`.execute(db);

  await sql`
    CREATE TABLE candidates (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      requisition_id uuid NOT NULL,
      full_name text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 160),
      email citext NOT NULL,
      phone text,
      source text NOT NULL DEFAULT 'OTHER' CHECK (source IN ('REFERRAL','CAREERS_SITE','JOB_BOARD','AGENCY','CAMPUS','OTHER')),
      current_company text,
      experience_months smallint CHECK (experience_months BETWEEN 0 AND 900),
      stage text NOT NULL DEFAULT 'APPLIED' CHECK (stage IN ('APPLIED','SCREENING','INTERVIEW','OFFER','HIRED','REJECTED','WITHDRAWN')),
      rejection_reason text,
      notes text,
      hired_employee_id uuid,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      CONSTRAINT candidates_requisition_email_key UNIQUE (requisition_id, email),
      CHECK (stage <> 'REJECTED' OR rejection_reason IS NOT NULL),
      CHECK (stage <> 'HIRED' OR hired_employee_id IS NOT NULL),
      FOREIGN KEY (company_id, requisition_id) REFERENCES job_requisitions(company_id, id),
      FOREIGN KEY (company_id, hired_employee_id) REFERENCES employees(company_id, id)
    )`.execute(db);
  await sql`CREATE INDEX candidates_requisition_idx ON candidates(requisition_id, stage)`.execute(db);

  // Append-only history of every stage change, with the human who made it.
  await sql`
    CREATE TABLE candidate_stage_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      candidate_id uuid NOT NULL,
      from_stage text,
      to_stage text NOT NULL,
      note text,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, candidate_id) REFERENCES candidates(company_id, id) ON DELETE CASCADE
    )`.execute(db);
  await sql`CREATE INDEX candidate_stage_events_idx ON candidate_stage_events(candidate_id, created_at)`.execute(db);

  await sql`
    CREATE TABLE interviews (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      candidate_id uuid NOT NULL,
      round_name text NOT NULL CHECK (length(round_name) BETWEEN 1 AND 80),
      scheduled_at timestamptz NOT NULL,
      duration_minutes smallint NOT NULL DEFAULT 45 CHECK (duration_minutes BETWEEN 10 AND 480),
      mode text NOT NULL DEFAULT 'VIDEO' CHECK (mode IN ('IN_PERSON','VIDEO','PHONE')),
      interviewer_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      status text NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','COMPLETED','CANCELLED')),
      rating smallint CHECK (rating BETWEEN 1 AND 5),
      recommendation text CHECK (recommendation IN ('STRONG_YES','YES','NO','STRONG_NO')),
      feedback text,
      feedback_at timestamptz,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (status <> 'COMPLETED' OR (rating IS NOT NULL AND recommendation IS NOT NULL AND feedback IS NOT NULL)),
      FOREIGN KEY (company_id, candidate_id) REFERENCES candidates(company_id, id) ON DELETE CASCADE
    )`.execute(db);
  await sql`CREATE INDEX interviews_interviewer_idx ON interviews(interviewer_user_id, scheduled_at)`.execute(db);

  await sql`
    CREATE TABLE offers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      candidate_id uuid NOT NULL,
      annual_ctc_paise bigint NOT NULL CHECK (annual_ctc_paise > 0),
      joining_date date NOT NULL,
      designation_id uuid,
      notes text,
      status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','ACCEPTED','DECLINED','WITHDRAWN')),
      created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
      approved_at timestamptz,
      responded_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (approved_by IS NULL OR approved_by <> created_by),
      CHECK (status IN ('DRAFT','WITHDRAWN') OR approved_by IS NOT NULL),
      FOREIGN KEY (company_id, candidate_id) REFERENCES candidates(company_id, id) ON DELETE CASCADE,
      FOREIGN KEY (company_id, designation_id) REFERENCES designations(company_id, id)
    )`.execute(db);
  // At most one live offer per candidate.
  await sql`CREATE UNIQUE INDEX offers_live_uq ON offers(candidate_id) WHERE status IN ('DRAFT','APPROVED','ACCEPTED')`.execute(db);

  // ---------------------------------------------------------------- Onboarding / offboarding
  await sql`
    CREATE TABLE checklist_templates (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      kind text NOT NULL CHECK (kind IN ('ONBOARDING','OFFBOARDING')),
      name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      CONSTRAINT checklist_templates_name_key UNIQUE (company_id, kind, name)
    )`.execute(db);
  await sql`
    CREATE TABLE checklist_template_tasks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      template_id uuid NOT NULL,
      title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
      assignee text NOT NULL CHECK (assignee IN ('HR','MANAGER','EMPLOYEE','IT')),
      due_offset_days smallint NOT NULL DEFAULT 0 CHECK (due_offset_days BETWEEN -180 AND 365),
      sort_order smallint NOT NULL DEFAULT 0,
      FOREIGN KEY (company_id, template_id) REFERENCES checklist_templates(company_id, id) ON DELETE CASCADE
    )`.execute(db);
  await sql`
    CREATE TABLE checklists (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      kind text NOT NULL CHECK (kind IN ('ONBOARDING','OFFBOARDING')),
      template_name text NOT NULL,
      anchor_date date NOT NULL,
      status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','COMPLETED','CANCELLED')),
      started_by uuid REFERENCES users(id) ON DELETE SET NULL,
      completed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id)
    )`.execute(db);
  await sql`CREATE UNIQUE INDEX checklists_open_uq ON checklists(employee_id, kind) WHERE status = 'OPEN'`.execute(db);
  await sql`
    CREATE TABLE checklist_tasks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      checklist_id uuid NOT NULL,
      title text NOT NULL,
      assignee text NOT NULL CHECK (assignee IN ('HR','MANAGER','EMPLOYEE','IT')),
      due_date date NOT NULL,
      sort_order smallint NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','DONE','NOT_APPLICABLE')),
      note text,
      completed_by uuid REFERENCES users(id) ON DELETE SET NULL,
      completed_at timestamptz,
      FOREIGN KEY (company_id, checklist_id) REFERENCES checklists(company_id, id) ON DELETE CASCADE,
      CHECK (status = 'PENDING' OR completed_by IS NOT NULL)
    )`.execute(db);

  // ---------------------------------------------------------------- Performance
  await sql`
    CREATE TABLE review_cycles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
      period_start date NOT NULL,
      period_end date NOT NULL,
      self_review_due date NOT NULL,
      manager_review_due date NOT NULL,
      status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ACTIVE','CLOSED')),
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      CONSTRAINT review_cycles_name_key UNIQUE (company_id, name),
      CHECK (period_end >= period_start AND manager_review_due >= self_review_due)
    )`.execute(db);
  await sql`
    CREATE TABLE goals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      cycle_id uuid,
      title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
      description text,
      weight smallint NOT NULL DEFAULT 0 CHECK (weight BETWEEN 0 AND 100),
      progress smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
      status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED','DROPPED')),
      due_date date,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id),
      FOREIGN KEY (company_id, cycle_id) REFERENCES review_cycles(company_id, id)
    )`.execute(db);
  await sql`CREATE INDEX goals_employee_idx ON goals(employee_id, status)`.execute(db);
  await sql`
    CREATE TABLE performance_reviews (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      cycle_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      reviewer_employee_id uuid,
      status text NOT NULL DEFAULT 'SELF_REVIEW' CHECK (status IN ('SELF_REVIEW','MANAGER_REVIEW','COMPLETED')),
      self_rating smallint CHECK (self_rating BETWEEN 1 AND 5),
      self_comments text,
      self_submitted_at timestamptz,
      manager_rating smallint CHECK (manager_rating BETWEEN 1 AND 5),
      manager_comments text,
      manager_submitted_by uuid REFERENCES users(id) ON DELETE SET NULL,
      manager_submitted_at timestamptz,
      acknowledged_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT performance_reviews_cycle_employee_key UNIQUE (cycle_id, employee_id),
      CHECK (status = 'SELF_REVIEW' OR self_submitted_at IS NOT NULL),
      CHECK (status <> 'COMPLETED' OR (manager_rating IS NOT NULL AND manager_submitted_at IS NOT NULL)),
      FOREIGN KEY (company_id, cycle_id) REFERENCES review_cycles(company_id, id),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id),
      FOREIGN KEY (company_id, reviewer_employee_id) REFERENCES employees(company_id, id)
    )`.execute(db);

  // ---------------------------------------------------------------- Helpdesk
  await sql`
    CREATE TABLE helpdesk_tickets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      number bigint GENERATED ALWAYS AS IDENTITY,
      raised_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      employee_id uuid,
      category text NOT NULL CHECK (category IN ('PAYROLL','LEAVE','ATTENDANCE','DOCUMENTS','IT','POLICY','OTHER')),
      subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
      description text NOT NULL CHECK (length(description) BETWEEN 1 AND 8000),
      priority text NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW','MEDIUM','HIGH','URGENT')),
      status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','WAITING','RESOLVED','CLOSED')),
      assignee_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      due_at timestamptz NOT NULL,
      first_response_at timestamptz,
      resolved_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id)
    )`.execute(db);
  await sql`CREATE INDEX helpdesk_tickets_company_status_idx ON helpdesk_tickets(company_id, status, due_at)`.execute(db);
  await sql`CREATE INDEX helpdesk_tickets_raised_by_idx ON helpdesk_tickets(raised_by)`.execute(db);
  await sql`
    CREATE TABLE ticket_comments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      ticket_id uuid NOT NULL,
      author_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
      is_internal boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (company_id, ticket_id) REFERENCES helpdesk_tickets(company_id, id) ON DELETE CASCADE
    )`.execute(db);

  // ---------------------------------------------------------------- Announcements and policies
  await sql`
    CREATE TABLE announcements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
      body text NOT NULL CHECK (length(body) BETWEEN 1 AND 8000),
      department_id uuid,
      pinned boolean NOT NULL DEFAULT false,
      expires_on date,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      archived_at timestamptz,
      FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id)
    )`.execute(db);
  await sql`
    CREATE TABLE policies (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
      title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
      category text NOT NULL CHECK (category IN ('LEAVE','ATTENDANCE','PAYROLL','CONDUCT','IT_SECURITY','BENEFITS','TRAVEL','OTHER')),
      requires_ack boolean NOT NULL DEFAULT false,
      status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','ARCHIVED')),
      draft_body text NOT NULL DEFAULT '',
      current_version integer NOT NULL DEFAULT 0,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      CONSTRAINT policies_title_key UNIQUE (company_id, title)
    )`.execute(db);
  // Published versions are immutable: a change is always a new version.
  await sql`
    CREATE TABLE policy_versions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      policy_id uuid NOT NULL,
      version integer NOT NULL CHECK (version > 0),
      body text NOT NULL CHECK (length(body) BETWEEN 1 AND 60000),
      change_note text,
      effective_from date NOT NULL,
      published_by uuid REFERENCES users(id) ON DELETE SET NULL,
      published_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (company_id, id),
      UNIQUE (policy_id, version),
      FOREIGN KEY (company_id, policy_id) REFERENCES policies(company_id, id)
    )`.execute(db);
  await sql`
    CREATE TABLE policy_acknowledgments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      policy_version_id uuid NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      acknowledged_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (policy_version_id, user_id),
      FOREIGN KEY (company_id, policy_version_id) REFERENCES policy_versions(company_id, id)
    )`.execute(db);

  await sql`
    CREATE FUNCTION append_only_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME;
    END $$`.execute(db);
  for (const t of ['candidate_stage_events', 'policy_versions', 'policy_acknowledgments']) {
    await sql`CREATE TRIGGER ${sql.raw(`${t}_append_only`)} BEFORE UPDATE ON ${sql.table(t)} FOR EACH ROW EXECUTE FUNCTION append_only_guard()`.execute(db);
  }

  for (const t of ['job_requisitions', 'candidates', 'offers', 'checklist_templates', 'review_cycles', 'goals',
    'performance_reviews', 'helpdesk_tickets', 'policies']) {
    await sql`CREATE TRIGGER ${sql.raw(`${t}_updated_at`)} BEFORE UPDATE ON ${sql.table(t)} FOR EACH ROW EXECUTE FUNCTION set_updated_at()`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const t of ['policy_acknowledgments', 'policy_versions', 'policies', 'announcements', 'ticket_comments',
    'helpdesk_tickets', 'performance_reviews', 'goals', 'review_cycles', 'checklist_tasks', 'checklists',
    'checklist_template_tasks', 'checklist_templates', 'offers', 'interviews', 'candidate_stage_events', 'candidates',
    'job_requisitions']) {
    await sql`DROP TABLE IF EXISTS ${sql.table(t)} CASCADE`.execute(db);
  }
  await sql`DROP FUNCTION IF EXISTS append_only_guard()`.execute(db);
}
