import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { DB } from '../db/index.js';
import { AppError } from './errors.js';
import type { FileStorage } from './storage.js';

export const REMOVED = '[removed]';
export const ANONYMOUS_NAME = 'Former employee';

export interface Blockers { notExited: boolean; retentionNotReached: boolean; alreadyAnonymised: boolean; openSettlement: boolean; openPayroll: boolean; retentionOff: boolean }

/**
 * Why an employee cannot be anonymised yet (all false = allowed). Retention is counted from the exit
 * date in whole years; an unpaid settlement or a payroll run that is not locked or cancelled blocks it,
 * because those still need the person's details.
 */
export async function anonymisationBlockers(db: DB, companyId: string, employeeId: string, today: string): Promise<Blockers | null> {
  const row = await db.selectFrom('employees as e').innerJoin('companies as c', 'c.id', 'e.company_id')
    .select(['e.status', 'e.exit_date', 'e.anonymised_at', 'c.personal_data_retention_years as years',
      sql<boolean>`e.exit_date IS NOT NULL AND c.personal_data_retention_years IS NOT NULL
        AND (e.exit_date + make_interval(years => c.personal_data_retention_years))::date <= ${today}::date`.as('due'),
      sql<boolean>`EXISTS (SELECT 1 FROM final_settlements s WHERE s.employee_id = e.id AND s.status IN ('DRAFT','SUBMITTED','APPROVED'))`.as('open_settlement'),
      sql<boolean>`EXISTS (SELECT 1 FROM payroll_run_employees p JOIN payroll_runs r ON r.id = p.run_id
        WHERE p.employee_id = e.id AND r.status NOT IN ('LOCKED','CANCELLED'))`.as('open_payroll')])
    .where('e.id', '=', employeeId).where('e.company_id', '=', companyId).executeTakeFirst();
  if (!row) return null;
  return {
    retentionOff: row.years === null, notExited: row.status !== 'EXITED', retentionNotReached: !row.due,
    alreadyAnonymised: !!row.anonymised_at, openSettlement: row.open_settlement, openPayroll: row.open_payroll,
  };
}
export const isBlocked = (b: Blockers) => Object.values(b).some(Boolean);

/**
 * Irreversibly removes a former employee's personal data, in one transaction, keeping what the company
 * must keep: the employee code, employment dates and status, department / designation, pay, payroll and
 * tax amounts, leave and attendance dates and durations, and the audit log (which is append-only and
 * holds ids and field names, not personal values).
 *
 * Removed: name (replaced by "Former employee"), contact details, date of birth, gender, address, exit
 * reason, emergency contacts, bank details, IP addresses, free-text notes and comments (leave reasons and
 * decision notes, reviews, goals, helpdesk tickets and comments, checklist notes, course notes, tax
 * declaration descriptions), certification credential ids, and every uploaded file of theirs (bytes
 * deleted from storage after the transaction commits; metadata marked removed). Their login, if it belongs
 * to this company only, is disabled and stripped of name, email, password and security codes; if it is also
 * used in another company, only this company's membership is removed.
 */
export async function anonymiseEmployee(db: DB, storage: FileStorage, companyId: string, employeeId: string, actorUserId: string, requestId: string) {
  const out = await db.transaction().execute(async (trx) => {
    // Claim the approved request inside the same transaction: two approvers cannot both run it, and
    // if anything below fails the request stays open and nothing has changed.
    const claim = await trx.updateTable('anonymisation_requests').set({ status: 'COMPLETED', decided_by: actorUserId, decided_at: new Date() })
      .where('id', '=', requestId).where('company_id', '=', companyId).where('employee_id', '=', employeeId).where('status', '=', 'REQUESTED')
      .where('requested_by', '<>', actorUserId).executeTakeFirst();
    if (!Number(claim.numUpdatedRows)) throw new AppError(409, 'CONFLICT', 'This request has already been decided.');
    await sql`SET LOCAL peopleos.anonymise = 'on'`.execute(trx);
    const e = await trx.selectFrom('employees').select(['id', 'user_id', 'employee_code']).where('id', '=', employeeId).where('company_id', '=', companyId)
      .forUpdate().executeTakeFirstOrThrow();
    const n: Record<string, number> = {};
    const count = (k: string, r: { numUpdatedRows?: bigint; numDeletedRows?: bigint }[] | { numUpdatedRows?: bigint; numDeletedRows?: bigint } | undefined) => {
      const list = Array.isArray(r) ? r : r ? [r] : [];
      n[k] = list.reduce((a, x) => a + Number(x.numUpdatedRows ?? x.numDeletedRows ?? 0n), 0);
    };

    // Files: documents and certificate attachments.
    const files = await trx.selectFrom('stored_files as f').select(['f.id', 'f.storage_key'])
      .where('f.company_id', '=', companyId).where('f.removed_at', 'is', null)
      .where((eb) => eb.or([
        eb.exists(eb.selectFrom('employee_documents as d').select('d.id').whereRef('d.file_id', '=', 'f.id').where('d.employee_id', '=', employeeId)),
        eb.exists(eb.selectFrom('certifications as k').select('k.id').whereRef('k.file_id', '=', 'f.id').where('k.employee_id', '=', employeeId)),
      ])).execute();
    if (files.length) {
      await trx.updateTable('stored_files').set({ removed_at: new Date(), original_name: 'removed' }).where('id', 'in', files.map((f) => f.id)).execute();
    }
    n.files = files.length;
    count('documents', await trx.updateTable('employee_documents')
      .set({ title: REMOVED, status: 'ARCHIVED', archived_by: sql`coalesce(archived_by, ${actorUserId}::uuid)`, archived_at: sql`coalesce(archived_at, now())`,
        archive_reason: 'Personal data anonymised' })
      .where('company_id', '=', companyId).where('employee_id', '=', employeeId).executeTakeFirst());

    count('emergencyContacts', await trx.deleteFrom('emergency_contacts').where('company_id', '=', companyId).where('employee_id', '=', employeeId).executeTakeFirst());
    count('bankDetails', await trx.deleteFrom('employee_payment_details').where('company_id', '=', companyId).where('employee_id', '=', employeeId).executeTakeFirst());
    count('attendance', await trx.updateTable('attendance_records').set({ check_in_ip: null, check_out_ip: null })
      .where('company_id', '=', companyId).where('employee_id', '=', employeeId).where((eb) => eb.or([eb('check_in_ip', 'is not', null), eb('check_out_ip', 'is not', null)])).executeTakeFirst());
    const leaveIds = trx.selectFrom('leave_requests').select('id').where('company_id', '=', companyId).where('employee_id', '=', employeeId);
    count('leave', await trx.updateTable('leave_requests')
      .set({ reason: null, decision_note: sql`CASE WHEN decision_note IS NULL THEN NULL ELSE ${REMOVED} END` })
      .where('company_id', '=', companyId).where('employee_id', '=', employeeId).executeTakeFirst());
    await trx.updateTable('leave_approvals').set({ note: sql`CASE WHEN note IS NULL THEN NULL ELSE ${REMOVED} END` }).where('request_id', 'in', leaveIds).execute();
    count('goals', await trx.updateTable('goals').set({ description: null }).where('company_id', '=', companyId).where('employee_id', '=', employeeId).executeTakeFirst());
    count('reviews', await trx.updateTable('performance_reviews')
      .set({ self_comments: sql`CASE WHEN self_comments IS NULL THEN NULL ELSE ${REMOVED} END`, manager_comments: sql`CASE WHEN manager_comments IS NULL THEN NULL ELSE ${REMOVED} END` })
      .where('company_id', '=', companyId).where('employee_id', '=', employeeId).executeTakeFirst());
    count('courses', await trx.updateTable('course_enrollments').set({ completion_note: null, cancel_note: null })
      .where('company_id', '=', companyId).where('employee_id', '=', employeeId).executeTakeFirst());
    count('certifications', await trx.updateTable('certifications').set({ credential_id: null, review_note: sql`CASE WHEN review_note IS NULL THEN NULL ELSE ${REMOVED} END` })
      .where('company_id', '=', companyId).where('employee_id', '=', employeeId).executeTakeFirst());
    count('taxDeclarations', await trx.updateTable('tax_declarations')
      .set({
        deductions: sql`(SELECT coalesce(jsonb_agg(jsonb_set(d, '{description}', 'null'::jsonb)), '[]'::jsonb) FROM jsonb_array_elements(deductions) d)`,
        review_note: sql`CASE WHEN review_note IS NULL THEN NULL ELSE ${REMOVED} END`,
      })
      .where('company_id', '=', companyId).where('employee_id', '=', employeeId).executeTakeFirst());
    const checklistIds = trx.selectFrom('checklists').select('id').where('company_id', '=', companyId).where('employee_id', '=', employeeId);
    count('checklistNotes', await trx.updateTable('checklist_tasks').set({ note: null }).where('checklist_id', 'in', checklistIds).where('note', 'is not', null).executeTakeFirst());
    const tickets = trx.selectFrom('helpdesk_tickets').select('id').where('company_id', '=', companyId)
      .where((eb) => (e.user_id ? eb.or([eb('employee_id', '=', employeeId), eb('raised_by', '=', e.user_id)]) : eb('employee_id', '=', employeeId)));
    await trx.updateTable('ticket_comments').set({ body: REMOVED }).where('ticket_id', 'in', tickets).execute();
    count('tickets', await trx.updateTable('helpdesk_tickets').set({ subject: REMOVED, description: REMOVED }).where('id', 'in', tickets).executeTakeFirst());

    // Login account.
    if (e.user_id) {
      const others = await trx.selectFrom('company_memberships').select('id').where('user_id', '=', e.user_id).where('company_id', '<>', companyId).execute();
      await trx.deleteFrom('company_memberships').where('user_id', '=', e.user_id).where('company_id', '=', companyId).execute();
      await trx.deleteFrom('notifications').where('user_id', '=', e.user_id).where('company_id', '=', companyId).execute();
      if (!others.length) {
        await trx.deleteFrom('sessions').where('user_id', '=', e.user_id).execute();
        await trx.deleteFrom('password_reset_tokens').where('user_id', '=', e.user_id).execute();
        await trx.updateTable('users').set({
          status: 'DISABLED', full_name: ANONYMOUS_NAME, email: `anonymised-${e.user_id}@invalid.local`,
          // Not a valid hash of any password: the account can never sign in again.
          password_hash: `disabled:${randomBytes(32).toString('hex')}`,
          mfa_enabled: false, mfa_secret_enc: null, mfa_pending_secret_enc: null, mfa_recovery_hashes: sql`'{}'::text[]`, last_login_at: null,
        }).where('id', '=', e.user_id).execute();
        n.account = 1;
      } else n.account = 0;
    }

    await trx.updateTable('employees').set({
      first_name: ANONYMOUS_NAME, last_name: '', work_email: null, work_phone: null, personal_email: null, personal_phone: null,
      date_of_birth: null, gender: null, address_line: null, city: null, state: null, postal_code: null, exit_reason: null,
      user_id: null, anonymised_at: new Date(),
    }).where('id', '=', employeeId).where('company_id', '=', companyId).execute();
    await trx.updateTable('anonymisation_requests').set({ summary: JSON.stringify(n) }).where('id', '=', requestId).execute();
    return { summary: n, keys: files.map((f) => f.storage_key), code: e.employee_code };
  });

  // Delete file bytes only after the database change is committed. A failure here leaves encrypted
  // bytes that nothing references any more; it is reported so an operator can remove them.
  const failed: string[] = [];
  for (const k of out.keys) await storage.remove(k).catch(() => failed.push(k));
  return { summary: out.summary, filesNotDeleted: failed.length, employeeCode: out.code };
}
