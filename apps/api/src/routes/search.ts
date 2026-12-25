import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { SearchResult } from '@peopleos/shared';
import { z } from 'zod';
import { requirePermission } from '../auth/plugin.js';
import { employeeScopeFilter } from '../auth/scope.js';
import { parse } from '../lib/validate.js';

const searchQuery = z.object({ q: z.string().trim().min(2).max(100) });

export async function searchRoutes(app: FastifyInstance) {
  const { db } = app;
  app.get('/api/search', async (req): Promise<SearchResult> => {
    const auth = requirePermission(req, 'employee.read');
    const { q } = parse(searchQuery, req.query);
    const term = `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const employees = await db.selectFrom('employees as e')
      .leftJoin('designations as g', 'g.id', 'e.designation_id')
      .select(['e.id', 'e.first_name', 'e.last_name', 'e.employee_code', 'g.title'])
      .where(employeeScopeFilter(auth))
      .where((eb) => eb.or([
        eb(sql`lower(e.first_name || ' ' || e.last_name)`, 'like', term),
        eb(sql`lower(e.employee_code)`, 'like', term),
      ]))
      .orderBy('e.first_name').limit(8).execute();
    const departments = auth.permissions.has('org.read')
      ? await db.selectFrom('departments').select(['id', 'name']).where('company_id', '=', auth.companyId)
        .where(sql`lower(name)`, 'like', term).orderBy('name').limit(5).execute()
      : [];
    return {
      employees: employees.map((e) => ({
        id: e.id, fullName: `${e.first_name} ${e.last_name}`.trim(), employeeCode: e.employee_code, designationTitle: e.title,
      })),
      departments,
    };
  });
}
