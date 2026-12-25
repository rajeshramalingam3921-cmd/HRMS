import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  candidateSchema, candidateStageSchema, candidateUpdateSchema, hireSchema, interviewFeedbackSchema, interviewSchema,
  offerActionSchema, offerSchema, roleHas, requisitionActionSchema, requisitionSchema, requisitionUpdateSchema,
  type CandidateDetail, type CandidateStage, type CandidateSummary, type Interview, type Offer, type Requisition, type RequisitionStatus,
} from '@peopleos/shared';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { startChecklist } from '../lib/lifecycle.js';
import { notify } from '../lib/notify.js';
import { parse } from '../lib/validate.js';

const idParam = z.object({ id: z.uuid() });
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
type Auth = AuthContext & { companyId: string };

/** Requisition state machine. Approval is maker-checker: never by the requester. */
const ACTIONS: Record<string, { from: RequisitionStatus[]; to: RequisitionStatus }> = {
  submit: { from: ['DRAFT', 'REJECTED'], to: 'PENDING_APPROVAL' },
  approve: { from: ['PENDING_APPROVAL'], to: 'OPEN' },
  reject: { from: ['PENDING_APPROVAL'], to: 'REJECTED' },
  hold: { from: ['OPEN'], to: 'ON_HOLD' },
  reopen: { from: ['ON_HOLD', 'CLOSED'], to: 'OPEN' },
  close: { from: ['OPEN', 'ON_HOLD', 'DRAFT'], to: 'CLOSED' },
};

export async function recruitmentRoutes(app: FastifyInstance) {
  const { db } = app;

  const reqQuery = (companyId: string) => db.selectFrom('job_requisitions as r')
    .leftJoin('departments as d', 'd.id', 'r.department_id')
    .leftJoin('branches as b', 'b.id', 'r.branch_id')
    .leftJoin('designations as g', 'g.id', 'r.designation_id')
    .leftJoin('users as ru', 'ru.id', 'r.requested_by')
    .leftJoin('users as du', 'du.id', 'r.decided_by')
    .selectAll('r')
    .select(['d.name as department_name', 'b.name as branch_name', 'g.title as designation_title', 'ru.full_name as requested_name', 'du.full_name as decided_name'])
    .where('r.company_id', '=', companyId);

  async function stageCounts(ids: string[]) {
    if (!ids.length) return new Map<string, Partial<Record<CandidateStage, number>>>();
    const rows = await db.selectFrom('candidates').select(['requisition_id', 'stage', sql<number>`count(*)::int`.as('n')])
      .where('requisition_id', 'in', ids).groupBy(['requisition_id', 'stage']).execute();
    const m = new Map<string, Partial<Record<CandidateStage, number>>>();
    for (const r of rows) m.set(r.requisition_id, { ...m.get(r.requisition_id), [r.stage]: r.n });
    return m;
  }

  function toReq(r: Awaited<ReturnType<ReturnType<typeof reqQuery>['execute']>>[number], counts: Partial<Record<CandidateStage, number>> = {}): Requisition {
    return {
      id: r.id, title: r.title, departmentId: r.department_id, departmentName: r.department_name, branchId: r.branch_id, branchName: r.branch_name,
      designationId: r.designation_id, designationTitle: r.designation_title, openings: r.openings, employmentType: r.employment_type,
      description: r.description, status: r.status, requestedBy: r.requested_name, requestedByUserId: r.requested_by,
      decidedBy: r.decided_name, decidedAt: iso(r.decided_at), decisionNote: r.decision_note, createdAt: iso(r.created_at)!, stageCounts: counts,
    };
  }

  async function getReq(auth: Auth, id: string) {
    const r = await reqQuery(auth.companyId).where('r.id', '=', id).executeTakeFirst();
    if (!r) throw notFound();
    return r;
  }

  async function assertRefs(companyId: string, b: { departmentId?: string | null; branchId?: string | null; designationId?: string | null }) {
    const check = async (table: 'departments' | 'branches' | 'designations', id: string | null | undefined, field: string) => {
      if (!id) return;
      const row = await db.selectFrom(table).select('id').where('id', '=', id).where('company_id', '=', companyId).executeTakeFirst();
      if (!row) throw badRequest('Please correct the highlighted fields.', { [field]: 'Not found' });
    };
    await check('departments', b.departmentId, 'departmentId');
    await check('branches', b.branchId, 'branchId');
    await check('designations', b.designationId, 'designationId');
  }

  // ---------------------------------------------------------------- Requisitions
  app.get('/api/recruitment/requisitions', async (req): Promise<Requisition[]> => {
    const auth = requirePermission(req, 'recruitment.read');
    const q = parse(z.object({ status: z.enum(['DRAFT', 'PENDING_APPROVAL', 'OPEN', 'ON_HOLD', 'CLOSED', 'REJECTED']).optional() }), req.query);
    let base = reqQuery(auth.companyId);
    if (q.status) base = base.where('r.status', '=', q.status);
    const rows = await base.orderBy(sql`CASE r.status WHEN 'PENDING_APPROVAL' THEN 0 WHEN 'OPEN' THEN 1 WHEN 'DRAFT' THEN 2 WHEN 'ON_HOLD' THEN 3 ELSE 4 END`).orderBy('r.created_at', 'desc').execute();
    const counts = await stageCounts(rows.map((r) => r.id));
    return rows.map((r) => toReq(r, counts.get(r.id)));
  });

  app.get('/api/recruitment/requisitions/:id', async (req): Promise<Requisition & { candidates: CandidateSummary[] }> => {
    const auth = requirePermission(req, 'recruitment.read');
    const { id } = parse(idParam, req.params);
    const r = await getReq(auth, id);
    const counts = await stageCounts([id]);
    const cands = await db.selectFrom('candidates').selectAll().where('requisition_id', '=', id).where('company_id', '=', auth.companyId)
      .orderBy('updated_at', 'desc').execute();
    return { ...toReq(r, counts.get(id)), candidates: cands.map(toCandidate) };
  });

  app.post('/api/recruitment/requisitions', async (req, reply) => {
    const auth = requirePermission(req, 'recruitment.manage');
    const b = parse(requisitionSchema, req.body);
    await assertRefs(auth.companyId, b);
    const row = await db.insertInto('job_requisitions').values({
      company_id: auth.companyId, title: b.title, department_id: b.departmentId ?? null, branch_id: b.branchId ?? null,
      designation_id: b.designationId ?? null, openings: b.openings, employment_type: b.employmentType, description: b.description,
      requested_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'requisition.created', entityType: 'job_requisition', entityId: row.id });
    return reply.code(201).send({ id: row.id });
  });

  app.patch('/api/recruitment/requisitions/:id', async (req) => {
    const auth = requirePermission(req, 'recruitment.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(requisitionUpdateSchema, req.body);
    const cur = await getReq(auth, id);
    if (!['DRAFT', 'REJECTED', 'ON_HOLD', 'OPEN'].includes(cur.status)) throw conflict('Closed requisitions cannot be edited.');
    await assertRefs(auth.companyId, b);
    await db.updateTable('job_requisitions').set({
      title: b.title, department_id: b.departmentId, branch_id: b.branchId, designation_id: b.designationId, openings: b.openings,
      employment_type: b.employmentType, description: b.description,
    }).where('id', '=', id).where('company_id', '=', auth.companyId).execute();
    await writeAudit(db, req, { action: 'requisition.updated', entityType: 'job_requisition', entityId: id, changedFields: Object.keys(b) });
    return { ok: true };
  });

  app.post('/api/recruitment/requisitions/:id/action', async (req) => {
    const auth = requirePermission(req, 'recruitment.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(requisitionActionSchema, req.body);
    const cur = await getReq(auth, id);
    const t = ACTIONS[b.action]!;
    if (!t.from.includes(cur.status)) throw conflict(`This requisition is ${cur.status.toLowerCase().replace('_', ' ')}; it cannot be ${b.action === 'hold' ? 'put on hold' : `${b.action}d`} now.`);
    const decision = b.action === 'approve' || b.action === 'reject';
    if (decision && cur.requested_by === auth.user.id) throw forbidden('A requisition must be approved by someone other than the person who raised it.');
    if (b.action === 'reject' && !b.note) throw badRequest('A reason is required to reject.', { note: 'Required' });
    await db.updateTable('job_requisitions').set({
      status: t.to,
      ...(decision ? { decided_by: auth.user.id, decided_at: new Date(), decision_note: b.note ?? null } : {}),
      ...(b.action === 'submit' ? { decided_by: null, decided_at: null, decision_note: null } : {}),
    }).where('id', '=', id).where('company_id', '=', auth.companyId).execute();
    if (decision) {
      await notify(db, { companyId: auth.companyId, userId: cur.requested_by, type: 'recruitment', link: `/recruitment/requisitions/${id}`,
        title: `Requisition ${b.action === 'approve' ? 'approved' : 'rejected'}: ${cur.title}`, body: b.note ?? undefined });
    }
    await writeAudit(db, req, { action: `requisition.${b.action}`, entityType: 'job_requisition', entityId: id, metadata: { from: cur.status, to: t.to } });
    return { status: t.to };
  });

  // ---------------------------------------------------------------- Candidates
  function toCandidate(c: { id: string; requisition_id: string; full_name: string; email: string; phone: string | null; source: string; current_company: string | null; experience_months: number | null; stage: CandidateStage; updated_at: Date; hired_employee_id: string | null }): CandidateSummary {
    return {
      id: c.id, requisitionId: c.requisition_id, fullName: c.full_name, email: c.email, phone: c.phone, source: c.source,
      currentCompany: c.current_company, experienceMonths: c.experience_months, stage: c.stage, updatedAt: iso(c.updated_at)!, hiredEmployeeId: c.hired_employee_id,
    };
  }

  async function getCandidate(auth: Auth, id: string) {
    const c = await db.selectFrom('candidates as c').innerJoin('job_requisitions as r', 'r.id', 'c.requisition_id')
      .selectAll('c').select(['r.title as requisition_title', 'r.status as requisition_status', 'r.employment_type', 'r.department_id', 'r.branch_id', 'r.designation_id as req_designation_id'])
      .where('c.id', '=', id).where('c.company_id', '=', auth.companyId).executeTakeFirst();
    if (!c) throw notFound();
    return c;
  }

  async function addStageEvent(companyId: string, candidateId: string, from: string | null, to: string, note: string | null | undefined, userId: string) {
    await db.insertInto('candidate_stage_events').values({ company_id: companyId, candidate_id: candidateId, from_stage: from, to_stage: to, note: note ?? null, created_by: userId }).execute();
  }

  app.post('/api/recruitment/requisitions/:id/candidates', async (req, reply) => {
    const auth = requirePermission(req, 'recruitment.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(candidateSchema, req.body);
    const r = await getReq(auth, id);
    if (r.status !== 'OPEN') throw conflict('Candidates can be added only to an open requisition.');
    const row = await db.insertInto('candidates').values({
      company_id: auth.companyId, requisition_id: id, full_name: b.fullName, email: b.email, phone: b.phone ?? null, source: b.source,
      current_company: b.currentCompany ?? null, experience_months: b.experienceMonths ?? null, notes: b.notes ?? null, created_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await addStageEvent(auth.companyId, row.id, null, 'APPLIED', null, auth.user.id);
    await writeAudit(db, req, { action: 'candidate.created', entityType: 'candidate', entityId: row.id, metadata: { requisitionId: id } });
    return reply.code(201).send({ id: row.id });
  });

  app.get('/api/recruitment/candidates/:id', async (req): Promise<CandidateDetail> => {
    const auth = requirePermission(req, 'recruitment.read');
    const { id } = parse(idParam, req.params);
    const c = await getCandidate(auth, id);
    const history = await db.selectFrom('candidate_stage_events as h').leftJoin('users as u', 'u.id', 'h.created_by')
      .select(['h.id', 'h.from_stage', 'h.to_stage', 'h.note', 'h.created_at', 'u.full_name']).where('h.candidate_id', '=', id).orderBy('h.created_at').execute();
    const offers = await db.selectFrom('offers as o').leftJoin('designations as g', 'g.id', 'o.designation_id')
      .leftJoin('users as cu', 'cu.id', 'o.created_by').leftJoin('users as au', 'au.id', 'o.approved_by')
      .selectAll('o').select(['g.title as designation_title', 'cu.full_name as created_name', 'au.full_name as approved_name'])
      .where('o.candidate_id', '=', id).orderBy('o.created_at', 'desc').execute();
    await writeAudit(db, req, { action: 'candidate.viewed', entityType: 'candidate', entityId: id });
    return {
      ...toCandidate(c), requisitionTitle: c.requisition_title, rejectionReason: c.rejection_reason, notes: c.notes,
      history: history.map((h) => ({ id: h.id, fromStage: h.from_stage, toStage: h.to_stage, note: h.note, by: h.full_name, at: iso(h.created_at)! })),
      interviews: await listInterviews(auth, { candidateId: id }, true),
      offers: offers.map((o): Offer => ({
        id: o.id, annualCtc: o.annual_ctc_paise, joiningDate: o.joining_date, designationId: o.designation_id, designationTitle: o.designation_title,
        notes: o.notes, status: o.status, createdBy: o.created_name, createdByUserId: o.created_by, approvedBy: o.approved_name, approvedAt: iso(o.approved_at), createdAt: iso(o.created_at)!,
      })),
    };
  });

  app.patch('/api/recruitment/candidates/:id', async (req) => {
    const auth = requirePermission(req, 'recruitment.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(candidateUpdateSchema, req.body);
    const c = await getCandidate(auth, id);
    if (c.stage === 'HIRED') throw conflict('Hired candidates are maintained through their employee record.');
    await db.updateTable('candidates').set({
      full_name: b.fullName, email: b.email, phone: b.phone, source: b.source, current_company: b.currentCompany,
      experience_months: b.experienceMonths, notes: b.notes,
    }).where('id', '=', id).where('company_id', '=', auth.companyId).execute();
    await writeAudit(db, req, { action: 'candidate.updated', entityType: 'candidate', entityId: id, changedFields: Object.keys(b) });
    return { ok: true };
  });

  /** Every stage change is a recorded human decision. Nothing here is automated. */
  app.post('/api/recruitment/candidates/:id/stage', async (req) => {
    const auth = requirePermission(req, 'recruitment.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(candidateStageSchema, req.body);
    const c = await getCandidate(auth, id);
    if (c.stage === 'HIRED') throw conflict('This candidate has already been hired.');
    if (!['OPEN', 'ON_HOLD'].includes(c.requisition_status)) throw conflict('The requisition is not open.');
    if (c.stage === b.stage) return { stage: c.stage };
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('candidates').set({ stage: b.stage, rejection_reason: b.stage === 'REJECTED' ? b.note! : null })
        .where('id', '=', id).where('company_id', '=', auth.companyId).execute();
      await trx.insertInto('candidate_stage_events').values({ company_id: auth.companyId, candidate_id: id, from_stage: c.stage, to_stage: b.stage, note: b.note ?? null, created_by: auth.user.id }).execute();
    });
    await writeAudit(db, req, { action: 'candidate.stage_changed', entityType: 'candidate', entityId: id, metadata: { from: c.stage, to: b.stage } });
    return { stage: b.stage };
  });

  // ---------------------------------------------------------------- Interviews
  async function listInterviews(auth: Auth, f: { candidateId?: string; interviewerUserId?: string; upcoming?: boolean }, withFeedback: boolean): Promise<Interview[]> {
    let q = db.selectFrom('interviews as i').innerJoin('candidates as c', 'c.id', 'i.candidate_id')
      .innerJoin('job_requisitions as r', 'r.id', 'c.requisition_id').leftJoin('users as u', 'u.id', 'i.interviewer_user_id')
      .selectAll('i').select(['c.full_name as candidate_name', 'r.title as requisition_title', 'u.full_name as interviewer_name'])
      .where('i.company_id', '=', auth.companyId);
    if (f.candidateId) q = q.where('i.candidate_id', '=', f.candidateId);
    if (f.interviewerUserId) q = q.where('i.interviewer_user_id', '=', f.interviewerUserId);
    const rows = await q.orderBy('i.scheduled_at', f.candidateId ? 'asc' : 'desc').limit(200).execute();
    return rows.map((i) => {
      const own = i.interviewer_user_id === auth.user.id;
      const fb = withFeedback || own;
      return {
        id: i.id, candidateId: i.candidate_id, candidateName: i.candidate_name, requisitionTitle: i.requisition_title, roundName: i.round_name,
        scheduledAt: iso(i.scheduled_at)!, durationMinutes: i.duration_minutes, mode: i.mode as Interview['mode'], interviewerUserId: i.interviewer_user_id,
        interviewerName: i.interviewer_name, status: i.status,
        rating: fb ? i.rating : null, recommendation: fb ? i.recommendation : null, feedback: fb ? i.feedback : null, feedbackAt: fb ? iso(i.feedback_at) : null,
      };
    });
  }

  /** Interviewers see only the interviews assigned to them, and only their own feedback. */
  app.get('/api/recruitment/interviews/mine', async (req): Promise<Interview[]> => {
    const auth = requirePermission(req, 'recruitment.interview');
    return listInterviews(auth, { interviewerUserId: auth.user.id }, false);
  });

  app.get('/api/recruitment/interviewers', async (req) => {
    const auth = requirePermission(req, 'recruitment.manage');
    const roles = ['SUPER_ADMIN', 'COMPANY_ADMIN', 'HR_ADMIN', 'HR_EXECUTIVE', 'DEPARTMENT_MANAGER', 'TEAM_LEADER', 'RECRUITER'];
    return db.selectFrom('company_memberships as m').innerJoin('users as u', 'u.id', 'm.user_id')
      .select(['u.id', 'u.full_name as name', 'm.role']).where('m.company_id', '=', auth.companyId).where('m.status', '=', 'ACTIVE')
      .where('u.status', '=', 'ACTIVE').where('m.role', 'in', roles as never[]).orderBy('u.full_name').execute();
  });

  app.post('/api/recruitment/candidates/:id/interviews', async (req, reply) => {
    const auth = requirePermission(req, 'recruitment.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(interviewSchema, req.body);
    const c = await getCandidate(auth, id);
    if (['HIRED', 'REJECTED', 'WITHDRAWN'].includes(c.stage)) throw conflict('Interviews cannot be scheduled for this candidate.');
    const member = await db.selectFrom('company_memberships').select('role').where('company_id', '=', auth.companyId)
      .where('user_id', '=', b.interviewerUserId).where('status', '=', 'ACTIVE').executeTakeFirst();
    if (!member) throw badRequest('Choose an interviewer from this company.', { interviewerUserId: 'Not found' });
    if (!roleHas(member.role, 'recruitment.interview')) throw badRequest('This person\'s role cannot interview candidates.', { interviewerUserId: 'Role lacks interview access' });
    const row = await db.insertInto('interviews').values({
      company_id: auth.companyId, candidate_id: id, round_name: b.roundName, scheduled_at: b.scheduledAt, duration_minutes: b.durationMinutes,
      mode: b.mode, interviewer_user_id: b.interviewerUserId, created_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    if (c.stage === 'APPLIED' || c.stage === 'SCREENING') {
      await db.updateTable('candidates').set({ stage: 'INTERVIEW' }).where('id', '=', id).execute();
      await addStageEvent(auth.companyId, id, c.stage, 'INTERVIEW', `Interview scheduled: ${b.roundName}`, auth.user.id);
    }
    await notify(db, { companyId: auth.companyId, userId: b.interviewerUserId, type: 'recruitment', link: '/recruitment?tab=interviews',
      title: `Interview assigned: ${c.full_name} (${b.roundName})`, body: c.requisition_title });
    await writeAudit(db, req, { action: 'interview.scheduled', entityType: 'interview', entityId: row.id, metadata: { candidateId: id } });
    return reply.code(201).send({ id: row.id });
  });

  async function getInterview(auth: Auth, id: string) {
    const i = await db.selectFrom('interviews').selectAll().where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!i) throw notFound();
    return i;
  }

  app.post('/api/recruitment/interviews/:id/feedback', async (req) => {
    const auth = requirePermission(req, 'recruitment.interview');
    const { id } = parse(idParam, req.params);
    const b = parse(interviewFeedbackSchema, req.body);
    const i = await getInterview(auth, id);
    if (i.interviewer_user_id !== auth.user.id) throw notFound();
    if (i.status !== 'SCHEDULED') throw conflict(i.status === 'COMPLETED' ? 'Feedback has already been submitted.' : 'This interview was cancelled.');
    await db.updateTable('interviews').set({ status: 'COMPLETED', rating: b.rating, recommendation: b.recommendation, feedback: b.feedback, feedback_at: new Date() })
      .where('id', '=', id).execute();
    if (i.created_by) {
      await notify(db, { companyId: auth.companyId, userId: i.created_by, type: 'recruitment', link: `/recruitment/candidates/${i.candidate_id}`, title: `Interview feedback submitted: ${i.round_name}` });
    }
    await writeAudit(db, req, { action: 'interview.feedback_submitted', entityType: 'interview', entityId: id });
    return { ok: true };
  });

  app.post('/api/recruitment/interviews/:id/cancel', async (req) => {
    const auth = requirePermission(req, 'recruitment.manage');
    const { id } = parse(idParam, req.params);
    const i = await getInterview(auth, id);
    if (i.status !== 'SCHEDULED') throw conflict('Only scheduled interviews can be cancelled.');
    await db.updateTable('interviews').set({ status: 'CANCELLED' }).where('id', '=', id).execute();
    await notify(db, { companyId: auth.companyId, userId: i.interviewer_user_id, type: 'recruitment', title: `Interview cancelled: ${i.round_name}` });
    await writeAudit(db, req, { action: 'interview.cancelled', entityType: 'interview', entityId: id });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Offers (maker-checker)
  app.post('/api/recruitment/candidates/:id/offers', async (req, reply) => {
    const auth = requirePermission(req, 'recruitment.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(offerSchema, req.body);
    const c = await getCandidate(auth, id);
    if (c.stage !== 'OFFER') throw conflict('Move the candidate to the Offer stage before drafting an offer.');
    await assertRefs(auth.companyId, { designationId: b.designationId });
    const row = await db.insertInto('offers').values({
      company_id: auth.companyId, candidate_id: id, annual_ctc_paise: b.annualCtc, joining_date: b.joiningDate,
      designation_id: b.designationId ?? c.req_designation_id ?? null, notes: b.notes ?? null, created_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'offer.created', entityType: 'offer', entityId: row.id, metadata: { candidateId: id } });
    return reply.code(201).send({ id: row.id });
  });

  app.post('/api/recruitment/offers/:id/action', async (req) => {
    const auth = requirePermission(req, 'recruitment.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(offerActionSchema, req.body);
    const o = await db.selectFrom('offers').selectAll().where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!o) throw notFound();
    const from: Record<string, string[]> = { approve: ['DRAFT'], accept: ['APPROVED'], decline: ['APPROVED'], withdraw: ['DRAFT', 'APPROVED'] };
    if (!from[b.action]!.includes(o.status)) throw conflict(`This offer is ${o.status.toLowerCase()}.`);
    if (b.action === 'approve' && o.created_by === auth.user.id) throw forbidden('An offer must be approved by someone other than the person who drafted it.');
    const to = { approve: 'APPROVED', accept: 'ACCEPTED', decline: 'DECLINED', withdraw: 'WITHDRAWN' }[b.action] as Offer['status'];
    await db.updateTable('offers').set({
      status: to,
      ...(b.action === 'approve' ? { approved_by: auth.user.id, approved_at: new Date() } : {}),
      ...(b.action === 'accept' || b.action === 'decline' ? { responded_at: new Date() } : {}),
    }).where('id', '=', id).execute();
    if (b.action === 'approve') await notify(db, { companyId: auth.companyId, userId: o.created_by, type: 'recruitment', link: `/recruitment/candidates/${o.candidate_id}`, title: 'Offer approved' });
    await writeAudit(db, req, { action: `offer.${b.action}`, entityType: 'offer', entityId: id, metadata: { from: o.status, to } });
    return { status: to };
  });

  // ---------------------------------------------------------------- Hire (human action; creates the employee record)
  app.post('/api/recruitment/candidates/:id/hire', async (req, reply) => {
    const auth = requirePermission(req, 'recruitment.manage');
    if (!auth.permissions.has('employee.create')) throw forbidden('Hiring creates an employee record; it needs permission to create employees.');
    const { id } = parse(idParam, req.params);
    const b = parse(hireSchema, req.body);
    const c = await getCandidate(auth, id);
    if (c.stage !== 'OFFER') throw conflict('Only candidates at the Offer stage can be hired.');
    const offer = await db.selectFrom('offers').select(['id', 'designation_id', 'joining_date', 'annual_ctc_paise']).where('candidate_id', '=', id).where('status', '=', 'ACCEPTED').executeTakeFirst();
    if (!offer) throw conflict('Record the candidate\'s acceptance of an approved offer first.');
    await assertRefs(auth.companyId, b);
    if (b.managerId) {
      const m = await db.selectFrom('employees').select('id').where('id', '=', b.managerId).where('company_id', '=', auth.companyId).executeTakeFirst();
      if (!m) throw badRequest('Please correct the highlighted fields.', { managerId: 'Not found' });
    }
    const [first, ...rest] = c.full_name.trim().split(/\s+/);
    const employeeId = await db.transaction().execute(async (trx) => {
      const e = await trx.insertInto('employees').values({
        company_id: auth.companyId, employee_code: b.employeeCode.toUpperCase(), first_name: first!, last_name: rest.join(' '),
        work_email: b.workEmail ?? null, personal_email: c.email, personal_phone: c.phone,
        department_id: b.departmentId, designation_id: b.designationId ?? offer.designation_id ?? null, branch_id: b.branchId ?? c.branch_id ?? null,
        manager_id: b.managerId ?? null, employment_type: c.employment_type as never, status: 'PROBATION', date_of_joining: b.dateOfJoining,
        created_by: auth.user.id, updated_by: auth.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('employment_events').values({
        company_id: auth.companyId, employee_id: e.id, event_type: 'JOINED', effective_date: b.dateOfJoining,
        details: JSON.stringify({ status: 'PROBATION', source: 'recruitment', candidateId: id, requisitionId: c.requisition_id }), created_by: auth.user.id,
      }).execute();
      await trx.updateTable('candidates').set({ stage: 'HIRED', hired_employee_id: e.id }).where('id', '=', id).execute();
      await trx.insertInto('candidate_stage_events').values({ company_id: auth.companyId, candidate_id: id, from_stage: 'OFFER', to_stage: 'HIRED', note: `Employee ${b.employeeCode.toUpperCase()} created`, created_by: auth.user.id }).execute();
      if (b.onboardingTemplateId) {
        await startChecklist(trx, { companyId: auth.companyId, employeeId: e.id, templateId: b.onboardingTemplateId, anchorDate: b.dateOfJoining, userId: auth.user.id, kind: 'ONBOARDING' });
      }
      return e.id;
    });
    await writeAudit(db, req, { action: 'candidate.hired', entityType: 'candidate', entityId: id, metadata: { employeeId } });
    await writeAudit(db, req, { action: 'employee.created', entityType: 'employee', entityId: employeeId, metadata: { source: 'recruitment' } });
    // Compensation is deliberately not copied from the offer: payroll enters it as a reviewed revision.
    return reply.code(201).send({ employeeId, offerCtc: offer.annual_ctc_paise });
  });
}
