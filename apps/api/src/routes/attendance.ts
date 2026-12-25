import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  dateRangeQuerySchema, decisionSchema, LEAVE_STATUSES, paginationQuerySchema, regularizationSchema, shiftCreateSchema,
  shiftUpdateSchema, type AttendanceSummaryRow, type AttendanceToday, type Paginated, type RegularizationItem, type Shift,
} from '@peopleos/shared';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { canDecideFor, employeeScopeFilter, findEmployeeInScope } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { buildDays, computeMetrics, ruleOf, shiftFor } from '../lib/attendance.js';
import { loadCalendar, localParts, nonWorkingReason, zonedToUtc } from '../lib/calendar.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notify, notifyEmployee, notifyRoles } from '../lib/notify.js';
import { parse } from '../lib/validate.js';

type Scoped = AuthContext & { companyId: string };
const idParam = z.object({ id: z.uuid() });

const toShift = (s: { id: string; name: string; start_time: string; end_time: string; grace_minutes: number; half_day_minutes: number; full_day_minutes: number; is_default: boolean }): Shift => ({
  id: s.id, name: s.name, startTime: s.start_time.slice(0, 5), endTime: s.end_time.slice(0, 5), graceMinutes: s.grace_minutes,
  halfDayMinutes: s.half_day_minutes, fullDayMinutes: s.full_day_minutes, isDefault: s.is_default,
});

export async function attendanceRoutes(app: FastifyInstance) {
  const { db } = app;

  const tzOf = async (companyId: string) =>
    (await db.selectFrom('companies').select('timezone').where('id', '=', companyId).executeTakeFirstOrThrow()).timezone;

  function selfEmployee(auth: Scoped) {
    if (!auth.permissions.has('attendance.self')) throw forbidden();
    if (!auth.employeeId) throw badRequest('Your account is not linked to an employee record.');
    return auth.employeeId;
  }

  async function resolveEmployee(auth: Scoped, employeeId: string | undefined) {
    if (!employeeId || employeeId === auth.employeeId) return selfEmployee(auth);
    if (!['attendance.read', 'attendance.approve', 'attendance.manage'].some((p) => auth.permissions.has(p as never))) throw forbidden();
    if (!(await findEmployeeInScope(db, auth, employeeId))) throw notFound('Employee not found');
    return employeeId;
  }

  // ---------------- Shifts ----------------
  app.get('/api/attendance/shifts', async (req): Promise<Shift[]> => {
    const auth = requirePermission(req);
    return (await db.selectFrom('shifts').selectAll().where('company_id', '=', auth.companyId).orderBy('name').execute()).map(toShift);
  });

  app.post('/api/attendance/shifts', async (req, reply) => {
    const auth = requirePermission(req, 'attendance.manage');
    const b = parse(shiftCreateSchema, req.body);
    if (b.fullDayMinutes < b.halfDayMinutes) throw badRequest('Full day must be at least half day.', { fullDayMinutes: 'Must be ≥ half-day minutes' });
    const id = await db.transaction().execute(async (trx) => {
      if (b.isDefault) await trx.updateTable('shifts').set({ is_default: false }).where('company_id', '=', auth.companyId).execute();
      return (await trx.insertInto('shifts').values({
        company_id: auth.companyId, name: b.name, start_time: b.startTime, end_time: b.endTime, grace_minutes: b.graceMinutes,
        half_day_minutes: b.halfDayMinutes, full_day_minutes: b.fullDayMinutes, is_default: b.isDefault,
      }).returning('id').executeTakeFirstOrThrow()).id;
    });
    await writeAudit(db, req, { action: 'shift.created', entityType: 'shift', entityId: id });
    return reply.code(201).send({ id });
  });

  app.patch('/api/attendance/shifts/:id', async (req) => {
    const auth = requirePermission(req, 'attendance.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(shiftUpdateSchema, req.body);
    await db.transaction().execute(async (trx) => {
      if (b.isDefault) await trx.updateTable('shifts').set({ is_default: false }).where('company_id', '=', auth.companyId).where('id', '<>', id).execute();
      const res = await trx.updateTable('shifts').set({
        name: b.name, start_time: b.startTime, end_time: b.endTime, grace_minutes: b.graceMinutes, half_day_minutes: b.halfDayMinutes,
        full_day_minutes: b.fullDayMinutes, is_default: b.isDefault,
      }).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
      if (Number(res.numUpdatedRows) !== 1) throw notFound();
    });
    await writeAudit(db, req, { action: 'shift.updated', entityType: 'shift', entityId: id, changedFields: Object.keys(b) });
    return { ok: true };
  });

  app.put('/api/attendance/shift-assignments', async (req) => {
    const auth = requirePermission(req, 'attendance.manage');
    const b = parse(z.object({ shiftId: z.uuid().nullable(), employeeIds: z.array(z.uuid()).min(1).max(500) }), req.body);
    if (b.shiftId && !(await db.selectFrom('shifts').select('id').where('id', '=', b.shiftId).where('company_id', '=', auth.companyId).executeTakeFirst())) throw notFound('Shift not found');
    const res = await db.updateTable('employees').set({ shift_id: b.shiftId }).where('company_id', '=', auth.companyId).where('id', 'in', b.employeeIds).executeTakeFirst();
    await writeAudit(db, req, { action: 'shift.assigned', entityType: 'shift', entityId: b.shiftId, metadata: { employees: b.employeeIds.length } });
    return { updated: Number(res.numUpdatedRows) };
  });

  // ---------------- Self service ----------------
  app.get('/api/attendance/today', async (req): Promise<AttendanceToday> => {
    const auth = requirePermission(req);
    const employeeId = selfEmployee(auth);
    const emp = await db.selectFrom('employees').select(['shift_id', 'branch_id']).where('id', '=', employeeId).executeTakeFirstOrThrow();
    const tz = await tzOf(auth.companyId);
    const today = localParts(tz).date;
    const shift = await shiftFor(db, auth.companyId, emp.shift_id);
    const cal = await loadCalendar(db, auth.companyId, today, today, emp.branch_id);
    const [day] = await buildDays(db, auth.companyId, employeeId, today, today);
    const reason = nonWorkingReason(cal, today);
    return { date: today, timezone: tz, shift: shift ? toShift(shift) : null, record: day?.checkIn ? day : null, isWorkingDay: !reason, nonWorkingReason: reason };
  });

  app.post('/api/attendance/check-in', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const auth = requirePermission(req);
    const employeeId = selfEmployee(auth);
    const emp = await db.selectFrom('employees').select(['shift_id', 'status']).where('id', '=', employeeId).executeTakeFirstOrThrow();
    if (emp.status === 'EXITED' || emp.status === 'INACTIVE') throw forbidden('Inactive employees cannot check in.');
    const tz = await tzOf(auth.companyId);
    const now = new Date();
    const today = localParts(tz, now).date;
    const rule = ruleOf(await shiftFor(db, auth.companyId, emp.shift_id));
    const m = computeMetrics(tz, rule, now, null);
    const res = await db.insertInto('attendance_records').values({
      company_id: auth.companyId, employee_id: employeeId, date: today, check_in: now, source: 'WEB', check_in_ip: req.ip,
      late_minutes: m.late, status: 'IN_PROGRESS',
    }).onConflict((oc) => oc.columns(['employee_id', 'date']).doNothing()).executeTakeFirst();
    if (Number(res.numInsertedOrUpdatedRows ?? 0) === 0) throw conflict('You have already checked in today.');
    await writeAudit(db, req, { action: 'attendance.check_in', entityType: 'employee', entityId: employeeId });
    return reply.code(201).send({ checkIn: now.toISOString(), lateMinutes: m.late });
  });

  app.post('/api/attendance/check-out', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const auth = requirePermission(req);
    const employeeId = selfEmployee(auth);
    const tz = await tzOf(auth.companyId);
    const now = new Date();
    const today = localParts(tz, now).date;
    const rec = await db.selectFrom('attendance_records').selectAll().where('employee_id', '=', employeeId).where('date', '=', today).executeTakeFirst();
    if (!rec?.check_in) throw conflict('Check in first.');
    if (rec.check_out) throw conflict('You have already checked out today. Request a correction if the time is wrong.');
    const emp = await db.selectFrom('employees').select('shift_id').where('id', '=', employeeId).executeTakeFirstOrThrow();
    const m = computeMetrics(tz, ruleOf(await shiftFor(db, auth.companyId, emp.shift_id)), new Date(rec.check_in), now);
    await db.updateTable('attendance_records').set({
      check_out: now, check_out_ip: req.ip, worked_minutes: m.worked, late_minutes: m.late, early_leave_minutes: m.early, overtime_minutes: m.overtime, status: m.status,
    }).where('id', '=', rec.id).execute();
    await writeAudit(db, req, { action: 'attendance.check_out', entityType: 'employee', entityId: employeeId });
    return { checkOut: now.toISOString(), workedMinutes: m.worked, status: m.status };
  });

  app.get('/api/attendance/days', async (req) => {
    const auth = requirePermission(req);
    const q = parse(dateRangeQuerySchema, req.query);
    const employeeId = await resolveEmployee(auth, q.employeeId);
    const days = await buildDays(db, auth.companyId, employeeId, q.from, q.to);
    return days.map(({ lopFraction: _l, unpaidLeaveFraction: _u, isWorkingDay: _w, ...d }) => d);
  });

  // ---------------- Manager / HR summary ----------------
  app.get('/api/attendance/summary', async (req): Promise<AttendanceSummaryRow[]> => {
    const auth = requirePermission(req);
    if (!['attendance.read', 'attendance.approve', 'attendance.manage'].some((p) => auth.permissions.has(p as never))) throw forbidden();
    const q = parse(dateRangeQuerySchema, req.query);
    const emps = await db.selectFrom('employees as e').leftJoin('departments as d', 'd.id', 'e.department_id')
      .select(['e.id', 'e.first_name', 'e.last_name', 'e.employee_code', 'd.name as dept'])
      .where(employeeScopeFilter(auth)).where('e.status', '<>', 'EXITED').where('e.date_of_joining', '<=', q.to)
      .orderBy('e.first_name').limit(500).execute();
    const rows: AttendanceSummaryRow[] = [];
    for (const e of emps) {
      const days = await buildDays(db, auth.companyId, e.id, q.from, q.to);
      rows.push({
        employee: { id: e.id, fullName: `${e.first_name} ${e.last_name}`.trim(), employeeCode: e.employee_code, departmentName: e.dept },
        present: days.filter((d) => d.status === 'PRESENT' || d.status === 'IN_PROGRESS').length,
        halfDay: days.filter((d) => d.status === 'HALF_DAY' || d.status === 'HALF_DAY_LEAVE').length,
        absent: days.filter((d) => d.status === 'ABSENT').length,
        leave: days.filter((d) => d.status === 'LEAVE').length + days.filter((d) => d.status === 'HALF_DAY_LEAVE').length * 0.5,
        late: days.filter((d) => d.lateMinutes > 0).length,
        workedMinutes: days.reduce((s, d) => s + d.workedMinutes, 0),
      });
    }
    return rows;
  });

  // ---------------- Regularization ----------------
  app.post('/api/attendance/regularizations', async (req, reply) => {
    const auth = requirePermission(req);
    const employeeId = selfEmployee(auth);
    const b = parse(regularizationSchema, req.body);
    const tz = await tzOf(auth.companyId);
    const today = localParts(tz).date;
    if (b.date > today) throw badRequest('You can only correct past or current days.', { date: 'In the future' });
    const emp = await db.selectFrom('employees as e').leftJoin('employees as m', 'm.id', 'e.manager_id')
      .select(['e.date_of_joining', 'e.first_name', 'e.last_name', 'm.user_id as manager_user']).where('e.id', '=', employeeId).executeTakeFirstOrThrow();
    if (b.date < emp.date_of_joining) throw badRequest('Date is before your joining date.', { date: 'Before joining' });
    const row = await db.insertInto('attendance_regularizations').values({
      company_id: auth.companyId, employee_id: employeeId, date: b.date, check_in: zonedToUtc(tz, b.date, b.checkIn),
      check_out: zonedToUtc(tz, b.date, b.checkOut), reason: b.reason, requested_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'attendance.regularization_requested', entityType: 'attendance_regularization', entityId: row.id });
    const n = { type: 'attendance.regularization', title: `${emp.first_name} ${emp.last_name}`.trim() + ` requested an attendance correction for ${b.date}`, link: '/attendance?tab=approvals' };
    if (emp.manager_user) await notify(db, { companyId: auth.companyId, userId: emp.manager_user, ...n });
    else await notifyRoles(db, auth.companyId, ['HR_ADMIN', 'HR_EXECUTIVE'], n);
    return reply.code(201).send({ id: row.id });
  });

  app.get('/api/attendance/regularizations', async (req): Promise<Paginated<RegularizationItem>> => {
    const auth = requirePermission(req);
    const q = parse(paginationQuerySchema.extend({ view: z.enum(['mine', 'approvals']).default('mine'), status: z.enum(LEAVE_STATUSES).optional() }), req.query);
    const tz = await tzOf(auth.companyId);
    let base = db.selectFrom('attendance_regularizations as r').innerJoin('employees as e', 'e.id', 'r.employee_id').where('r.company_id', '=', auth.companyId);
    if (q.view === 'mine') {
      if (!auth.employeeId) return { items: [], page: 1, pageSize: q.pageSize, total: 0 };
      base = base.where('r.employee_id', '=', auth.employeeId);
    } else {
      if (!auth.permissions.has('attendance.approve') && !auth.permissions.has('attendance.manage')) throw forbidden();
      if (!auth.permissions.has('attendance.manage')) base = base.where(employeeScopeFilter(auth));
      if (auth.employeeId) base = base.where('r.employee_id', '<>', auth.employeeId);
    }
    const status = q.status ?? (q.view === 'approvals' ? 'PENDING' : undefined);
    if (status) base = base.where('r.status', '=', status);
    const [{ total }, rows] = await Promise.all([
      base.select(sql<number>`count(*)::int`.as('total')).executeTakeFirstOrThrow(),
      base.select(['r.id', 'r.employee_id', 'r.date', 'r.check_in', 'r.check_out', 'r.reason', 'r.status', 'r.decision_note', 'r.created_at', 'e.first_name', 'e.last_name', 'e.employee_code'])
        .orderBy('r.created_at', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
    ]);
    const hhmm = (d: Date) => { const m = localParts(tz, d).minutes; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
    const items: RegularizationItem[] = [];
    for (const r of rows) {
      items.push({
        id: r.id, employee: { id: r.employee_id, fullName: `${r.first_name} ${r.last_name}`.trim(), employeeCode: r.employee_code }, date: r.date,
        checkIn: hhmm(new Date(r.check_in)), checkOut: hhmm(new Date(r.check_out)), reason: r.reason, status: r.status, decisionNote: r.decision_note,
        createdAt: new Date(r.created_at).toISOString(),
        canDecide: r.status === 'PENDING' && await canDecideFor(db, auth, r.employee_id, 'attendance.approve', 'attendance.manage'),
      });
    }
    return { items, page: q.page, pageSize: q.pageSize, total };
  });

  async function decideReg(auth: Scoped, id: string, action: 'APPROVED' | 'REJECTED', note: string | null) {
    const tz = await tzOf(auth.companyId);
    return db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('attendance_regularizations').selectAll().where('id', '=', id).where('company_id', '=', auth.companyId).forUpdate().executeTakeFirst();
      if (!r) throw notFound('Request not found');
      if (!(await canDecideFor(db, auth, r.employee_id, 'attendance.approve', 'attendance.manage'))) {
        if (r.employee_id === auth.employeeId) throw forbidden('You cannot approve your own request.');
        throw notFound('Request not found');
      }
      if (r.status !== 'PENDING') throw conflict(`This request is already ${r.status.toLowerCase()}.`);
      let previous: { checkIn: string | null; checkOut: string | null } | null = null;
      if (action === 'APPROVED') {
        const emp = await trx.selectFrom('employees').select('shift_id').where('id', '=', r.employee_id).executeTakeFirstOrThrow();
        const m = computeMetrics(tz, ruleOf(await shiftFor(db, auth.companyId, emp.shift_id)), new Date(r.check_in), new Date(r.check_out));
        const existing = await trx.selectFrom('attendance_records').select(['check_in', 'check_out']).where('employee_id', '=', r.employee_id).where('date', '=', r.date).executeTakeFirst();
        previous = existing ? { checkIn: existing.check_in ? new Date(existing.check_in).toISOString() : null, checkOut: existing.check_out ? new Date(existing.check_out).toISOString() : null } : null;
        await trx.insertInto('attendance_records').values({
          company_id: auth.companyId, employee_id: r.employee_id, date: r.date, check_in: r.check_in, check_out: r.check_out, source: 'MANUAL',
          worked_minutes: m.worked, late_minutes: m.late, early_leave_minutes: m.early, overtime_minutes: m.overtime, status: m.status,
        }).onConflict((oc) => oc.columns(['employee_id', 'date']).doUpdateSet({
          check_in: r.check_in, check_out: r.check_out, source: 'MANUAL', worked_minutes: m.worked, late_minutes: m.late,
          early_leave_minutes: m.early, overtime_minutes: m.overtime, status: m.status,
        })).execute();
      }
      await trx.updateTable('attendance_regularizations').set({ status: action, decided_by: auth.user.id, decided_at: new Date(), decision_note: note }).where('id', '=', id).execute();
      return { r, previous };
    });
  }

  for (const [path, action] of [['approve', 'APPROVED'], ['reject', 'REJECTED']] as const) {
    app.post(`/api/attendance/regularizations/:id/${path}`, async (req) => {
      const auth = requirePermission(req);
      const { id } = parse(idParam, req.params);
      const { note } = parse(decisionSchema, req.body ?? {});
      if (action === 'REJECTED' && !note) throw badRequest('Add a reason for rejecting.', { note: 'Required when rejecting' });
      const { r, previous } = await decideReg(auth, id, action, note ?? null);
      // Previous punch times are kept in the audit trail so corrections are traceable.
      await writeAudit(db, req, { action: `attendance.regularization_${action.toLowerCase()}`, entityType: 'attendance_regularization', entityId: id,
        metadata: { date: r.date, previous } });
      await notifyEmployee(db, auth.companyId, r.employee_id, { type: 'attendance.regularization', title: `Your attendance correction for ${r.date} was ${action.toLowerCase()}`, body: note ?? undefined, link: '/attendance' });
      return { ok: true };
    });
  }

  app.post('/api/attendance/regularizations/:id/cancel', async (req) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const res = await db.updateTable('attendance_regularizations').set({ status: 'CANCELLED' })
      .where('id', '=', id).where('company_id', '=', auth.companyId).where('employee_id', '=', auth.employeeId ?? '').where('status', '=', 'PENDING').executeTakeFirst();
    if (Number(res.numUpdatedRows) !== 1) throw notFound('Request not found');
    return { ok: true };
  });
}
