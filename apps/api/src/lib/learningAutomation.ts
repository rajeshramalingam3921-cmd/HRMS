import { sql } from 'kysely';
import type { DB } from '../db/index.js';
import { notifyEmployee } from './notify.js';

export interface AutomationResult { runId: string; runDate: string; recertifications: number; ruleAssignments: number }

/**
 * Creates the enrollments that recertification and assignment rules call for, for one company.
 *
 * Idempotent: running it again the same day (or concurrently — an advisory lock serialises runs)
 * creates nothing new. It never re-creates an assignment someone cancelled:
 * - Recertification: only when the course has auto_recertify on, the latest completion expires
 *   within the course's lead time, and nothing has been enrolled for that person and course since
 *   that completion.
 * - Rules: only for employees with no enrollment of the course except cancelled ones from other
 *   sources, and none ever created by this rule.
 * Only active / probation employees get new assignments; employees in their notice period, inactive
 * or exited get none. Notifications are in-app only.
 */
export async function runLearningAutomation(db: DB, companyId: string, today: string, trigger: 'SCHEDULED' | 'MANUAL', runBy: string | null): Promise<AutomationResult> {
  const created = await db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${'learning-automation:' + companyId}))`.execute(trx);

    const recert = await sql<{ employee_id: string; course_id: string }>`
      INSERT INTO course_enrollments (company_id, course_id, employee_id, source, due_date, auto_reason)
      SELECT c.company_id, c.id, l.employee_id, 'ASSIGNED', greatest(l.expires_on, ${today}::date), 'RECERTIFICATION'
      FROM courses c
      JOIN LATERAL (
        SELECT DISTINCT ON (x.employee_id) x.employee_id, x.completed_at,
          (x.completed_at + make_interval(months => c.validity_months))::date AS expires_on
        FROM course_enrollments x WHERE x.course_id = c.id AND x.status = 'COMPLETED'
        ORDER BY x.employee_id, x.completed_at DESC
      ) l ON true
      JOIN employees e ON e.id = l.employee_id AND e.company_id = c.company_id
      WHERE c.company_id = ${companyId} AND c.status = 'ACTIVE' AND c.auto_recertify AND c.validity_months IS NOT NULL
        AND l.expires_on <= ${today}::date + c.recert_lead_days
        AND e.status IN ('ACTIVE', 'PROBATION')
        AND NOT EXISTS (SELECT 1 FROM course_enrollments y WHERE y.course_id = c.id AND y.employee_id = l.employee_id AND y.created_at > l.completed_at)
      ON CONFLICT DO NOTHING
      RETURNING employee_id, course_id`.execute(trx);

    const rules = await sql<{ employee_id: string; course_id: string }>`
      INSERT INTO course_enrollments (company_id, course_id, employee_id, source, due_date, auto_reason, rule_id)
      SELECT r.company_id, r.course_id, e.id, 'ASSIGNED', ${today}::date + r.due_days, 'RULE', r.id
      FROM course_assignment_rules r
      JOIN courses c ON c.id = r.course_id
      JOIN employees e ON e.company_id = r.company_id
      WHERE r.company_id = ${companyId} AND r.is_active AND c.status = 'ACTIVE'
        AND e.status IN ('ACTIVE', 'PROBATION') AND e.date_of_joining <= ${today}::date
        AND (r.applies_to = 'EVERYONE' OR e.date_of_joining >= r.effective_from)
        AND (r.department_id IS NULL OR e.department_id = r.department_id)
        AND (r.branch_id IS NULL OR e.branch_id = r.branch_id)
        AND (r.designation_id IS NULL OR e.designation_id = r.designation_id)
        AND (r.employment_type IS NULL OR e.employment_type = r.employment_type)
        AND NOT EXISTS (SELECT 1 FROM course_enrollments y WHERE y.course_id = r.course_id AND y.employee_id = e.id
          AND (y.status <> 'CANCELLED' OR y.rule_id = r.id))
      ON CONFLICT DO NOTHING
      RETURNING employee_id, course_id`.execute(trx);

    const run = await trx.insertInto('learning_automation_runs').values({
      company_id: companyId, run_date: today, trigger, run_by: runBy, recertifications: recert.rows.length, rule_assignments: rules.rows.length,
    }).returning('id').executeTakeFirstOrThrow();
    return { runId: run.id, recert: recert.rows, rules: rules.rows };
  });

  const all = [...created.recert.map((r) => ({ ...r, kind: 'recert' as const })), ...created.rules.map((r) => ({ ...r, kind: 'rule' as const }))];
  if (all.length) {
    const titles = new Map((await db.selectFrom('courses').select(['id', 'title']).where('company_id', '=', companyId)
      .where('id', 'in', [...new Set(all.map((a) => a.course_id))]).execute()).map((c) => [c.id, c.title]));
    for (const a of all) {
      await notifyEmployee(db, companyId, a.employee_id, {
        type: 'learning', link: '/learning',
        title: a.kind === 'recert' ? `Recertification due: ${titles.get(a.course_id)}` : `Course assigned: ${titles.get(a.course_id)}`,
      });
    }
  }
  return { runId: created.runId, runDate: today, recertifications: created.recert.length, ruleAssignments: created.rules.length };
}
