import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { DashboardSummary } from '@peopleos/shared';
import { requirePermission } from '../auth/plugin.js';
import { employeeScopeFilter } from '../auth/scope.js';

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

    return {
      asOf: new Date().toISOString(),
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
      unavailableModules: ['attendance', 'leave', 'payroll', 'recruitment'],
    };
  });
}
