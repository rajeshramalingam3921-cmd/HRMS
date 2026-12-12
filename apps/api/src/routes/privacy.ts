import type { FastifyInstance, FastifyReply } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  anonymisationDecisionSchema, anonymisationRequestSchema, privacySettingsSchema,
  type AnonymisationBlocker, type AnonymisationRequestItem, type PrivacyOverview,
} from '@peopleos/shared';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { findEmployeeInScope } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { anonymisationBlockers, anonymiseEmployee, isBlocked } from '../lib/anonymise.js';
import { localParts } from '../lib/calendar.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notify } from '../lib/notify.js';
import { LocalFileStorage } from '../lib/storage.js';
import { buildPersonalData } from '../lib/personalData.js';
import { parse } from '../lib/validate.js';

const idParam = z.object({ id: z.uuid() });

/**
 * Personal-data requests. An employee can download their own data at any time; HR with
 * privacy.manage and employee.sensitive.read can produce it for an employee in their data scope (for a
 * request made to HR); pay, tax and bank sections are included only if they may also view pay (compensation.read).
 * Every download is audited (who, for whom, which route) without the contents.
 */
export async function privacyRoutes(app: FastifyInstance) {
  const { db, config } = app;
  const storage = new LocalFileStorage(config.FILE_STORAGE_DIR);
  const today = async (companyId: string) =>
    localParts((await db.selectFrom('companies').select('timezone').where('id', '=', companyId).executeTakeFirstOrThrow()).timezone).date;

  const send = async (reply: FastifyReply, auth: AuthContext & { companyId: string }, employeeId: string, code: string, self: boolean, req: Parameters<typeof writeAudit>[1]) => {
    const includePay = self || auth.permissions.has('compensation.read');
    const data = await buildPersonalData(db, auth.companyId, employeeId, { includePay });
    await writeAudit(db, req, { action: 'privacy.personal_data_exported', entityType: 'employee', entityId: employeeId, metadata: { requestedBy: self ? 'self' : 'hr', includesPay: includePay } });
    const file = `personal-data-${code.replace(/[^A-Za-z0-9_-]/g, '_')}-${data.generatedAt.slice(0, 10)}.json`;
    return reply.header('Content-Type', 'application/json; charset=utf-8').header('Content-Disposition', `attachment; filename="${file}"`)
      .header('Cache-Control', 'no-store').send(JSON.stringify(data, null, 2));
  };

  app.get('/api/me/personal-data', async (req, reply) => {
    const auth = requirePermission(req);
    if (!auth.employeeId) throw badRequest('Your account is not linked to an employee record.');
    const e = await db.selectFrom('employees').select('employee_code').where('id', '=', auth.employeeId).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!e) throw notFound('Employee not found');
    return send(reply, auth, auth.employeeId, e.employee_code, true, req);
  });

  app.get('/api/employees/:id/personal-data', async (req, reply) => {
    const auth = requirePermission(req, 'privacy.manage', 'employee.sensitive.read');
    const { id } = parse(idParam, req.params);
    const e = await findEmployeeInScope(db, auth, id);
    if (!e) throw notFound('Employee not found');
    return send(reply, auth, id, e.employee_code, auth.employeeId === id, req);
  });

  // ---------- Retention and anonymisation (privacy.manage, company-wide) ----------

  const requestRows = (companyId: string) => db.selectFrom('anonymisation_requests as a')
    .innerJoin('employees as e', 'e.id', 'a.employee_id').leftJoin('users as r', 'r.id', 'a.requested_by').leftJoin('users as d', 'd.id', 'a.decided_by')
    .select(['a.id', 'a.employee_id', 'e.employee_code', 'e.first_name', 'e.last_name', 'a.status', 'a.reason', 'a.requested_by', 'r.full_name as requester',
      'a.requested_at', 'd.full_name as decider', 'a.decided_at', 'a.decision_note', 'a.summary'])
    .where('a.company_id', '=', companyId);
  const toItem = (r: Awaited<ReturnType<ReturnType<typeof requestRows>['execute']>>[number], userId: string): AnonymisationRequestItem => ({
    id: r.id, employee: { id: r.employee_id, code: r.employee_code, name: `${r.first_name} ${r.last_name}`.trim() }, status: r.status, reason: r.reason,
    requestedBy: r.requester, requestedAt: new Date(r.requested_at).toISOString(), decidedBy: r.decider, decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
    decisionNote: r.decision_note, summary: r.summary,
    canDecide: r.status === 'REQUESTED' && r.requested_by !== userId, canCancel: r.status === 'REQUESTED' && r.requested_by === userId,
  });

  app.get('/api/privacy', async (req): Promise<PrivacyOverview> => {
    const auth = requirePermission(req, 'privacy.manage');
    const company = await db.selectFrom('companies').select(['personal_data_retention_years as years', 'timezone']).where('id', '=', auth.companyId).executeTakeFirstOrThrow();
    const day = localParts(company.timezone).date;
    const candidates = company.years === null ? [] : await db.selectFrom('employees as e')
      .select(['e.id', 'e.employee_code', 'e.first_name', 'e.last_name', 'e.exit_date',
        sql<string>`(e.exit_date + make_interval(years => ${company.years}::int))::date::text`.as('eligible_since'),
        sql<boolean>`EXISTS (SELECT 1 FROM final_settlements s WHERE s.employee_id = e.id AND s.status IN ('DRAFT','SUBMITTED','APPROVED'))`.as('open_settlement'),
        sql<boolean>`EXISTS (SELECT 1 FROM payroll_run_employees p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = e.id AND r.status NOT IN ('LOCKED','CANCELLED'))`.as('open_payroll'),
        sql<boolean>`EXISTS (SELECT 1 FROM anonymisation_requests a WHERE a.employee_id = e.id AND a.status = 'REQUESTED')`.as('open_request')])
      .where('e.company_id', '=', auth.companyId).where('e.status', '=', 'EXITED').where('e.anonymised_at', 'is', null).where('e.exit_date', 'is not', null)
      .where(sql<boolean>`(e.exit_date + make_interval(years => ${company.years}::int))::date <= ${day}::date`)
      .orderBy('e.exit_date').limit(200).execute();
    const requests = await requestRows(auth.companyId).orderBy('a.requested_at', 'desc').limit(50).execute();
    return {
      retentionYears: company.years, today: day,
      candidates: candidates.map((c) => ({
        employeeId: c.id, employeeCode: c.employee_code, name: `${c.first_name} ${c.last_name}`.trim(), exitDate: c.exit_date!, eligibleSince: c.eligible_since,
        blockers: ([c.open_settlement && 'OPEN_SETTLEMENT', c.open_payroll && 'OPEN_PAYROLL', c.open_request && 'OPEN_REQUEST'] as const).filter(Boolean) as AnonymisationBlocker[],
      })),
      requests: requests.map((r) => toItem(r, auth.user.id)),
    };
  });

  app.put('/api/privacy/settings', async (req) => {
    const auth = requirePermission(req, 'privacy.manage');
    const b = parse(privacySettingsSchema, req.body);
    const before = await db.selectFrom('companies').select('personal_data_retention_years as years').where('id', '=', auth.companyId).executeTakeFirstOrThrow();
    await db.updateTable('companies').set({ personal_data_retention_years: b.retentionYears }).where('id', '=', auth.companyId).execute();
    await writeAudit(db, req, { action: 'privacy.retention_changed', entityType: 'company', entityId: auth.companyId, metadata: { from: before.years, to: b.retentionYears } });
    return { ok: true };
  });

  app.post('/api/privacy/anonymisations', async (req, reply) => {
    const auth = requirePermission(req, 'privacy.manage');
    const b = parse(anonymisationRequestSchema, req.body);
    const blockers = await anonymisationBlockers(db, auth.companyId, b.employeeId, await today(auth.companyId));
    if (!blockers) throw notFound('Employee not found');
    if (blockers.retentionOff) throw conflict('Set a retention period before anonymising anyone.');
    if (isBlocked(blockers)) throw conflict(explain(blockers));
    const row = await db.insertInto('anonymisation_requests').values({ company_id: auth.companyId, employee_id: b.employeeId, reason: b.reason, requested_by: auth.user.id })
      .onConflict((oc) => oc.doNothing()).returning('id').executeTakeFirst();
    if (!row) throw conflict('There is already an open request for this person.');
    await writeAudit(db, req, { action: 'privacy.anonymisation_requested', entityType: 'employee', entityId: b.employeeId, metadata: { requestId: row.id } });
    // Ask the other people who can decide (a different person must approve).
    const approvers = await db.selectFrom('company_memberships').select('user_id').where('company_id', '=', auth.companyId).where('status', '=', 'ACTIVE')
      .where('role', 'in', ['HR_ADMIN', 'COMPANY_ADMIN']).where('user_id', '<>', auth.user.id).execute();
    for (const a of approvers) await notify(db, { companyId: auth.companyId, userId: a.user_id, type: 'privacy', title: 'An anonymisation request needs a second approval', link: '/privacy' });
    return reply.code(201).send({ id: row.id });
  });

  app.post('/api/privacy/anonymisations/:id/decision', async (req) => {
    const auth = requirePermission(req, 'privacy.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(anonymisationDecisionSchema, req.body);
    const r = await db.selectFrom('anonymisation_requests as a').innerJoin('employees as e', 'e.id', 'a.employee_id')
      .select(['a.id', 'a.status', 'a.employee_id', 'a.requested_by', 'e.employee_code']).where('a.id', '=', id).where('a.company_id', '=', auth.companyId).executeTakeFirst();
    if (!r) throw notFound('Request not found');
    if (r.status !== 'REQUESTED') throw conflict('This request has already been decided.');
    if (r.requested_by === auth.user.id) throw forbidden('A different person must decide a request you made.');
    if (b.decision === 'REJECT') {
      const res = await db.updateTable('anonymisation_requests').set({ status: 'REJECTED', decided_by: auth.user.id, decided_at: new Date(), decision_note: b.note })
        .where('id', '=', id).where('status', '=', 'REQUESTED').executeTakeFirst();
      if (!Number(res.numUpdatedRows)) throw conflict('This request has already been decided.');
      await writeAudit(db, req, { action: 'privacy.anonymisation_rejected', entityType: 'employee', entityId: r.employee_id, metadata: { requestId: id } });
      await notify(db, { companyId: auth.companyId, userId: r.requested_by, type: 'privacy', title: 'Your anonymisation request was rejected', body: b.note, link: '/privacy' });
      return { ok: true };
    }
    if (b.confirmEmployeeCode !== r.employee_code) throw badRequest('The employee code does not match.', { confirmEmployeeCode: 'Type the employee code exactly as shown' });
    const blockers = await anonymisationBlockers(db, auth.companyId, r.employee_id, await today(auth.companyId));
    if (!blockers || blockers.retentionOff || isBlocked(blockers)) throw conflict(blockers ? explain(blockers) : 'Employee not found');
    const result = await anonymiseEmployee(db, storage, auth.companyId, r.employee_id, auth.user.id, id);
    if (result.filesNotDeleted) await db.updateTable('anonymisation_requests').set({ summary: JSON.stringify({ ...result.summary, filesNotDeleted: result.filesNotDeleted }) }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'privacy.employee_anonymised', entityType: 'employee', entityId: r.employee_id, metadata: { requestId: id, ...result.summary, filesNotDeleted: result.filesNotDeleted } });
    if (result.filesNotDeleted) req.log.error({ requestId: id, count: result.filesNotDeleted }, 'anonymisation: some stored files could not be deleted');
    await notify(db, { companyId: auth.companyId, userId: r.requested_by, type: 'privacy', title: `Employee ${r.employee_code} has been anonymised`, link: '/privacy' });
    return { ok: true, summary: result.summary, filesNotDeleted: result.filesNotDeleted };
  });

  app.post('/api/privacy/anonymisations/:id/cancel', async (req) => {
    const auth = requirePermission(req, 'privacy.manage');
    const { id } = parse(idParam, req.params);
    const res = await db.updateTable('anonymisation_requests').set({ status: 'CANCELLED', decided_by: auth.user.id, decided_at: new Date() })
      .where('id', '=', id).where('company_id', '=', auth.companyId).where('requested_by', '=', auth.user.id).where('status', '=', 'REQUESTED').executeTakeFirst();
    if (!Number(res.numUpdatedRows)) throw notFound('No open request of yours with this id');
    await writeAudit(db, req, { action: 'privacy.anonymisation_cancelled', entityType: 'anonymisation_request', entityId: id });
    return { ok: true };
  });
}

function explain(b: { notExited: boolean; retentionNotReached: boolean; alreadyAnonymised: boolean; openSettlement: boolean; openPayroll: boolean }) {
  if (b.alreadyAnonymised) return 'This person has already been anonymised.';
  if (b.notExited) return 'Only employees who have exited can be anonymised.';
  if (b.retentionNotReached) return 'The retention period since this person’s exit date has not ended yet.';
  if (b.openSettlement) return 'Their final settlement is not paid or cancelled yet.';
  if (b.openPayroll) return 'They are in a payroll run that is not locked or cancelled yet.';
  return 'This person cannot be anonymised yet.';
}
