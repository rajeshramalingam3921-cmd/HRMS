import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { findEmployeeInScope } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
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
  const { db } = app;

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
}
