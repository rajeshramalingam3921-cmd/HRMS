import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { DashboardSummary } from '@peopleos/shared';
import { requirePermission } from '../auth/plugin.js';
import { employeeScopeFilter } from '../auth/scope.js';
import { awaitingCaller } from '../lib/leaveApproval.js';
import { loadCalendar, localParts, nonWorkingReason } from '../lib/calendar.js';

/**
 * Every number here is computed from the database within the caller's
 * tenant and data scope. Modules that have no data source yet are listed
 * in `unavailableModules`; the UI says so rather than showing invented figures.
 */
export async function dashboardRoutes(app: FastifyInstance) {
  const { db } = app;

  app.get('/api/dashboard/summary', async (req): Promise<DashboardSummary> => {
    const auth = requirePermission(req, 'dashboard.read');
    const scoped = () => db.selectFrom('employees as e').where(employeeScopeFilter(auth));

    const counts = await scoped().select([
      sql<number>`count(*) FILTER (WHERE e.status <> 'EXITED')::int`.as('total'),
      sql<number>`count(*) FILTER (WHERE e.status = 'ACTIVE')::int`.as('active'),
      sql<number>`count(*) FILTER (WHERE e.status = 'PROBATION')::int`.as('probation'),
      sql<number>`count(*) FILTER (WHERE e.status = 'NOTICE_PERIOD')::int`.as('notice'),
      sql<number>`count(*) FILTER (WHERE e.status = 'INACTIVE')::int`.as('inactive'),
      sql<number>`count(*) FILTER (WHERE e.status = 'EXITED')::int`.as('exited'),
      sql<number>`count(*) FILTER (WHERE e.date_of_joining BETWEEN current_date - 30 AND current_date)::int`.as('new_hires'),
      sql<number>`count(*) FILTER (WHERE e.exit_date BETWEEN current_date AND current_date + 30)::int`.as('upcoming_exits'),
      sql<number>`count(*) FILTER (WHERE e.status = 'PROBATION' AND e.probation_end_date BETWEEN current_date AND current_date + 30)::int`.as('probation_ending'),
    ]).executeTakeFirstOrThrow();

    const byDepartment = await scoped()
      .leftJoin('departments as d', 'd.id', 'e.department_id')
      .select(['d.id', sql<string>`coalesce(d.name, 'Unassigned')`.as('name'), sql<number>`count(*)::int`.as('count')])
      .where('e.status', '<>', 'EXITED')
      .groupBy(['d.id', 'd.name']).orderBy('count', 'desc').execute();

    const byBranch = await scoped()
      .leftJoin('branches as b', 'b.id', 'e.branch_id')
      .select(['b.id', sql<string>`coalesce(b.name, 'Unassigned')`.as('name'), sql<number>`count(*)::int`.as('count')])
      .where('e.status', '<>', 'EXITED')
      .groupBy(['b.id', 'b.name']).orderBy('count', 'desc').execute();

    const byType = await scoped()
      .select(['e.employment_type', sql<number>`count(*)::int`.as('count')])
      .where('e.status', '<>', 'EXITED')
      .groupBy('e.employment_type').orderBy('count', 'desc').execute();

    const scopedRows = scoped().select(['e.date_of_joining', 'e.exit_date']);
    const movement = await db
      .with('scoped', () => scopedRows)
      .with('months', () => db.selectNoFrom(
        sql<string>`generate_series(date_trunc('month', current_date) - interval '11 months', date_trunc('month', current_date), interval '1 month')::date`.as('month'),
      ))
      .selectFrom('months as m')
      .select([
        sql<string>`to_char(m.month, 'YYYY-MM')`.as('month'),
        sql<number>`(SELECT count(*) FROM scoped s WHERE date_trunc('month', s.date_of_joining) = m.month)::int`.as('joiners'),
        sql<number>`(SELECT count(*) FROM scoped s WHERE s.exit_date <= current_date AND date_trunc('month', s.exit_date) = m.month)::int`.as('exits'),
      ])
      .orderBy('m.month').execute();

    // Today's attendance (only for roles that can read attendance).
    let today: DashboardSummary['today'] = null;
    const canAttendance = ['attendance.read', 'attendance.approve', 'attendance.manage'].some((p) => auth.permissions.has(p as never));
    if (canAttendance) {
      const company = await db.selectFrom('companies').select('timezone').where('id', '=', auth.companyId).executeTakeFirstOrThrow();
      const date = localParts(company.timezone).date;
      const cal = await loadCalendar(db, auth.companyId, date, date, null);
      const reason = nonWorkingReason(cal, date);
      const t = await scoped()
        .leftJoin('attendance_records as a', (j) => j.onRef('a.employee_id', '=', 'e.id').on('a.date', '=', date))
        .select([
          sql<number>`count(*) FILTER (WHERE a.check_in IS NOT NULL)::int`.as('present'),
          sql<number>`count(*) FILTER (WHERE a.late_minutes > 0)::int`.as('late'),
          sql<number>`count(*) FILTER (WHERE a.check_in IS NULL AND EXISTS (SELECT 1 FROM leave_requests r WHERE r.employee_id = e.id
            AND r.status = 'APPROVED' AND r.start_date <= ${date} AND r.end_date >= ${date}))::int`.as('on_leave'),
          sql<number>`count(*) FILTER (WHERE a.check_in IS NULL AND NOT EXISTS (SELECT 1 FROM leave_requests r WHERE r.employee_id = e.id
            AND r.status = 'APPROVED' AND r.start_date <= ${date} AND r.end_date >= ${date}))::int`.as('missing'),
        ])
        .where('e.status', 'in', ['ACTIVE', 'PROBATION', 'NOTICE_PERIOD']).where('e.date_of_joining', '<=', date)
        .executeTakeFirstOrThrow();
      today = { date, isWorkingDay: !reason, nonWorkingReason: reason, present: t.present, late: t.late, onLeave: t.on_leave, notCheckedIn: reason ? 0 : t.missing };
    }

    // Requests waiting for this user's decision.
    const pendingFor = async (table: 'attendance_regularizations', approve: 'attendance.approve', manage: 'attendance.manage') => {
      if (!auth.permissions.has(approve) && !auth.permissions.has(manage)) return 0;
      let q = db.selectFrom(`${table} as r` as 'leave_requests as r').innerJoin('employees as e', 'e.id', 'r.employee_id')
        .select(sql<number>`count(*)::int`.as('n')).where('r.company_id', '=', auth.companyId).where('r.status', '=', 'PENDING');
      if (!auth.permissions.has(manage)) q = q.where(employeeScopeFilter(auth));
      if (auth.employeeId) q = q.where('r.employee_id', '<>', auth.employeeId);
      return (await q.executeTakeFirstOrThrow()).n;
    };
    const pendingApprovals = {
      leave: (await db.selectFrom('leave_requests as r').innerJoin('employees as e', 'e.id', 'r.employee_id')
        .select(sql<number>`count(*)::int`.as('n')).where(awaitingCaller(auth) as never).executeTakeFirstOrThrow()).n,
      attendance: await pendingFor('attendance_regularizations', 'attendance.approve', 'attendance.manage'),
    };

    // Recruitment and helpdesk counts, each only for roles that can see that module.
    let recruitment: DashboardSummary['recruitment'] = null;
    if (auth.permissions.has('recruitment.read')) {
      const r = await db.selectFrom('job_requisitions as r').select([
        sql<number>`count(*) FILTER (WHERE r.status = 'OPEN')::int`.as('open'),
        sql<number>`coalesce(sum(r.openings) FILTER (WHERE r.status = 'OPEN'), 0)::int`.as('positions'),
        sql<number>`count(*) FILTER (WHERE r.status = 'PENDING_APPROVAL' AND r.requested_by <> ${auth.user.id})::int`.as('awaiting'),
        sql<number>`(SELECT count(*) FROM candidates c WHERE c.company_id = ${auth.companyId} AND c.stage IN ('APPLIED','SCREENING','INTERVIEW','OFFER'))::int`.as('active'),
      ]).where('r.company_id', '=', auth.companyId).executeTakeFirstOrThrow();
      recruitment = { openRequisitions: r.open, openPositions: r.positions, activeCandidates: r.active, awaitingApproval: auth.permissions.has('recruitment.manage') ? r.awaiting : 0 };
    }
    let helpdesk: DashboardSummary['helpdesk'] = null;
    if (auth.permissions.has('helpdesk.manage')) {
      const h = await db.selectFrom('helpdesk_tickets').select([
        sql<number>`count(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED'))::int`.as('open'),
        sql<number>`count(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED') AND due_at < now())::int`.as('overdue'),
        sql<number>`count(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED') AND assignee_user_id IS NULL)::int`.as('unassigned'),
      ]).where('company_id', '=', auth.companyId).executeTakeFirstOrThrow();
      helpdesk = { open: h.open, overdue: h.overdue, unassigned: h.unassigned };
    }

    let learning: DashboardSummary['learning'] = null;
    if (auth.permissions.has('learning.read') || auth.permissions.has('learning.manage')) {
      const inScope = scoped().select('e.id');
      const l = await db.selectNoFrom([
        sql<number>`(SELECT count(*) FROM course_enrollments x WHERE x.employee_id IN (${inScope}) AND x.status IN ('ASSIGNED','IN_PROGRESS') AND x.due_date < current_date)::int`.as('overdue'),
        sql<number>`(SELECT count(*) FROM certifications k WHERE k.employee_id IN (${inScope}) AND k.expires_on BETWEEN current_date AND current_date + 60 AND k.status = 'VERIFIED')::int`.as('expiring'),
        sql<number>`(SELECT count(*) FROM certifications k WHERE k.company_id = ${auth.companyId} AND k.status = 'PENDING' AND k.employee_id <> ${auth.employeeId ?? '00000000-0000-0000-0000-000000000000'})::int`.as('pending'),
      ]).executeTakeFirstOrThrow();
      learning = { overdueCourses: l.overdue, expiringCertifications: l.expiring, pendingVerifications: auth.permissions.has('learning.manage') ? l.pending : 0 };
    }

    return {
      asOf: new Date().toISOString(),
      recruitment,
      helpdesk,
      learning,
      today,
      pendingApprovals,
      scope: auth.employeeScope ?? 'self',
      headcount: {
        total: counts.total, active: counts.active, probation: counts.probation, noticePeriod: counts.notice,
        inactive: counts.inactive, exited: counts.exited,
      },
      newHiresLast30Days: counts.new_hires,
      upcomingExits30Days: counts.upcoming_exits,
      probationEnding30Days: counts.probation_ending,
      byDepartment: byDepartment.map((r) => ({ id: r.id, name: r.name, count: r.count })),
      byBranch: byBranch.map((r) => ({ id: r.id, name: r.name, count: r.count })),
      byEmploymentType: byType.map((r) => ({ type: r.employment_type, count: r.count })),
      movement,
      unavailableModules: [],
    };
  });
}
