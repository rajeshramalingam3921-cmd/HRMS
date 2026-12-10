import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import {
  branchInputSchema, branchUpdateSchema, departmentInputSchema, departmentUpdateSchema,
  designationInputSchema, designationUpdateSchema,
  type Branch, type Department, type Designation,
} from '@peopleos/shared';
import { z } from 'zod';
import { requirePermission } from '../auth/plugin.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse } from '../lib/validate.js';

const idParam = z.object({ id: z.uuid() });
const nonExited = sql<number>`count(e.id) FILTER (WHERE e.status <> 'EXITED')::int`;

function diffKeys(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  return Object.keys(after).filter((k) => after[k] !== undefined && before[k] !== after[k]);
}

export async function orgRoutes(app: FastifyInstance) {
  const { db } = app;

  // ---------- Branches ----------
  app.get('/api/branches', async (req): Promise<Branch[]> => {
    const auth = requirePermission(req, 'org.read');
    const rows = await db.selectFrom('branches as b')
      .leftJoin('employees as e', (j) => j.onRef('e.branch_id', '=', 'b.id').onRef('e.company_id', '=', 'b.company_id'))
      .select(['b.id', 'b.name', 'b.code', 'b.city', 'b.state', 'b.country_code', 'b.is_active', nonExited.as('employee_count')])
      .where('b.company_id', '=', auth.companyId)
      .groupBy('b.id').orderBy('b.name').execute();
    return rows.map((r) => ({
      id: r.id, name: r.name, code: r.code, city: r.city, state: r.state, countryCode: r.country_code,
      isActive: r.is_active, employeeCount: r.employee_count,
    }));
  });

  app.post('/api/branches', async (req, reply) => {
    const auth = requirePermission(req, 'org.manage');
    const b = parse(branchInputSchema, req.body);
    const row = await db.insertInto('branches').values({
      company_id: auth.companyId, name: b.name, code: b.code.toUpperCase(), city: b.city ?? null, state: b.state ?? null,
      country_code: b.countryCode, is_active: b.isActive,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'branch.created', entityType: 'branch', entityId: row.id, changedFields: Object.keys(b) });
    return reply.code(201).send({ id: row.id });
  });

  app.patch('/api/branches/:id', async (req) => {
    const auth = requirePermission(req, 'org.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(branchUpdateSchema, req.body);
    const before = await db.selectFrom('branches').selectAll().where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!before) throw notFound();
    const patch = {
      name: b.name, code: b.code?.toUpperCase(), city: b.city, state: b.state, country_code: b.countryCode, is_active: b.isActive,
    };
    await db.updateTable('branches').set(patch).where('id', '=', id).where('company_id', '=', auth.companyId).execute();
    await writeAudit(db, req, { action: 'branch.updated', entityType: 'branch', entityId: id, changedFields: diffKeys(before, patch) });
    return { ok: true };
  });

  // ---------- Departments ----------
  app.get('/api/departments', async (req): Promise<Department[]> => {
    const auth = requirePermission(req, 'org.read');
    const rows = await db.selectFrom('departments as d')
      .leftJoin('employees as e', (j) => j.onRef('e.department_id', '=', 'd.id').onRef('e.company_id', '=', 'd.company_id'))
      .select(['d.id', 'd.name', 'd.code', 'd.parent_id', 'd.is_active', nonExited.as('employee_count')])
      .where('d.company_id', '=', auth.companyId)
      .groupBy('d.id').orderBy('d.name').execute();
    return rows.map((r) => ({
      id: r.id, name: r.name, code: r.code, parentId: r.parent_id, isActive: r.is_active, employeeCount: r.employee_count,
    }));
  });

  async function assertParentValid(companyId: string, parentId: string | null | undefined, selfId?: string) {
    if (!parentId) return;
    const parent = await db.selectFrom('departments').select('id').where('id', '=', parentId).where('company_id', '=', companyId).executeTakeFirst();
    if (!parent) throw badRequest('Parent department not found.', { parentId: 'Parent department not found' });
    if (selfId) {
      // Reject cycles: the new parent must not be this department or one of its descendants.
      const cycle = await sql<{ id: string }>`
        WITH RECURSIVE sub AS (
          SELECT id FROM departments WHERE id = ${selfId} AND company_id = ${companyId}
          UNION SELECT d.id FROM departments d JOIN sub ON d.parent_id = sub.id WHERE d.company_id = ${companyId}
        ) SELECT id FROM sub WHERE id = ${parentId}`.execute(db);
      if (cycle.rows.length) throw badRequest('A department cannot be nested under itself.', { parentId: 'Creates a cycle' });
    }
  }

  app.post('/api/departments', async (req, reply) => {
    const auth = requirePermission(req, 'org.manage');
    const d = parse(departmentInputSchema, req.body);
    await assertParentValid(auth.companyId, d.parentId);
    const row = await db.insertInto('departments').values({
      company_id: auth.companyId, name: d.name, code: d.code.toUpperCase(), parent_id: d.parentId ?? null, is_active: d.isActive,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'department.created', entityType: 'department', entityId: row.id, changedFields: Object.keys(d) });
    return reply.code(201).send({ id: row.id });
  });

  app.patch('/api/departments/:id', async (req) => {
    const auth = requirePermission(req, 'org.manage');
    const { id } = parse(idParam, req.params);
    const d = parse(departmentUpdateSchema, req.body);
    const before = await db.selectFrom('departments').selectAll().where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!before) throw notFound();
    await assertParentValid(auth.companyId, d.parentId, id);
    const patch = { name: d.name, code: d.code?.toUpperCase(), parent_id: d.parentId, is_active: d.isActive };
    await db.updateTable('departments').set(patch).where('id', '=', id).where('company_id', '=', auth.companyId).execute();
    await writeAudit(db, req, { action: 'department.updated', entityType: 'department', entityId: id, changedFields: diffKeys(before, patch) });
    return { ok: true };
  });

  // ---------- Designations ----------
  app.get('/api/designations', async (req): Promise<Designation[]> => {
    const auth = requirePermission(req, 'org.read');
    const rows = await db.selectFrom('designations as g')
      .leftJoin('employees as e', (j) => j.onRef('e.designation_id', '=', 'g.id').onRef('e.company_id', '=', 'g.company_id'))
      .select(['g.id', 'g.title', 'g.level', 'g.is_active', nonExited.as('employee_count')])
      .where('g.company_id', '=', auth.companyId)
      .groupBy('g.id').orderBy('g.title').execute();
    return rows.map((r) => ({ id: r.id, title: r.title, level: r.level, isActive: r.is_active, employeeCount: r.employee_count }));
  });

  app.post('/api/designations', async (req, reply) => {
    const auth = requirePermission(req, 'org.manage');
    const g = parse(designationInputSchema, req.body);
    const row = await db.insertInto('designations').values({
      company_id: auth.companyId, title: g.title, level: g.level ?? null, is_active: g.isActive,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'designation.created', entityType: 'designation', entityId: row.id, changedFields: Object.keys(g) });
    return reply.code(201).send({ id: row.id });
  });

  app.patch('/api/designations/:id', async (req) => {
    const auth = requirePermission(req, 'org.manage');
    const { id } = parse(idParam, req.params);
    const g = parse(designationUpdateSchema, req.body);
    const before = await db.selectFrom('designations').selectAll().where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!before) throw notFound();
    const patch = { title: g.title, level: g.level, is_active: g.isActive };
    await db.updateTable('designations').set(patch).where('id', '=', id).where('company_id', '=', auth.companyId).execute();
    await writeAudit(db, req, { action: 'designation.updated', entityType: 'designation', entityId: id, changedFields: diffKeys(before, patch) });
    return { ok: true };
  });
}
