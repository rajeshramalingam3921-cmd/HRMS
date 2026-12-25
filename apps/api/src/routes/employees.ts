import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  employeeCreateSchema, employeeListQuerySchema, employeeUpdateSchema,
  type EmployeeDetail, type EmployeeSummary, type Paginated, type TimelineEvent,
} from '@peopleos/shared';
import type { DB } from '../db/index.js';
import type { EmployeeRow, EmployeeUpdate } from '../db/types.js';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { canSeeSensitive, employeeScopeFilter } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { parse } from '../lib/validate.js';

type ScopedAuth = AuthContext & { companyId: string };
const idParam = z.object({ id: z.uuid() });

/** Columns treated as sensitive personal data (field-level restricted). */
const SENSITIVE_COLUMNS = [
  'personal_email', 'personal_phone', 'date_of_birth', 'gender', 'address_line', 'city', 'state', 'postal_code',
] as const;
const SENSITIVE_INPUT_KEYS = [
  'personalEmail', 'personalPhone', 'dateOfBirth', 'gender', 'addressLine', 'city', 'state', 'postalCode', 'emergencyContacts',
] as const;

const INPUT_TO_COLUMN = {
  employeeCode: 'employee_code', firstName: 'first_name', lastName: 'last_name', workEmail: 'work_email',
  workPhone: 'work_phone', branchId: 'branch_id', departmentId: 'department_id', designationId: 'designation_id',
  managerId: 'manager_id', employmentType: 'employment_type', status: 'status', dateOfJoining: 'date_of_joining',
  probationEndDate: 'probation_end_date', confirmationDate: 'confirmation_date', exitDate: 'exit_date',
  exitReason: 'exit_reason', personalEmail: 'personal_email', personalPhone: 'personal_phone',
  dateOfBirth: 'date_of_birth', gender: 'gender', addressLine: 'address_line', city: 'city', state: 'state',
  postalCode: 'postal_code',
} as const satisfies Record<string, keyof EmployeeRow>;

const fullName = (r: { first_name: string; last_name: string }) => `${r.first_name} ${r.last_name}`.trim();
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const today = () => new Date().toISOString().slice(0, 10);

async function findScopedEmployee(db: DB, auth: ScopedAuth, id: string) {
  return db.selectFrom('employees as e').selectAll('e').where('e.id', '=', id).where(employeeScopeFilter(auth)).executeTakeFirst();
}

/** Validate that referenced org records exist in the caller's company (also enforced by composite FKs). */
async function assertReferences(db: DB, companyId: string, refs: {
  branchId?: string | null; departmentId?: string | null; designationId?: string | null; managerId?: string | null;
}, selfId?: string) {
  const fields: Record<string, string> = {};
  const check = async (table: 'branches' | 'departments' | 'designations' | 'employees', id: string | null | undefined, key: string, label: string) => {
    if (!id) return;
    const row = await db.selectFrom(table).select('id').where('id', '=', id).where('company_id', '=', companyId).executeTakeFirst();
    if (!row) fields[key] = `${label} not found`;
  };
  await check('branches', refs.branchId, 'branchId', 'Branch');
  await check('departments', refs.departmentId, 'departmentId', 'Department');
  await check('designations', refs.designationId, 'designationId', 'Designation');
  await check('employees', refs.managerId, 'managerId', 'Manager');
  if (selfId && refs.managerId) {
    if (refs.managerId === selfId) fields.managerId = 'An employee cannot report to themselves';
    else {
      const cycle = await sql<{ id: string }>`
        WITH RECURSIVE reports AS (
          SELECT id FROM employees WHERE company_id = ${companyId} AND manager_id = ${selfId}
          UNION SELECT c.id FROM employees c JOIN reports r ON c.manager_id = r.id WHERE c.company_id = ${companyId}
        ) SELECT id FROM reports WHERE id = ${refs.managerId}`.execute(db);
      if (cycle.rows.length) fields.managerId = 'This manager reports to the employee (circular reporting line)';
    }
  }
  if (Object.keys(fields).length) throw badRequest('Please correct the highlighted fields.', fields);
}

async function loadDetail(db: DB, auth: ScopedAuth, id: string, req: FastifyRequest): Promise<EmployeeDetail> {
  const e = await findScopedEmployee(db, auth, id);
  if (!e) throw notFound('Employee not found');
  const [branch, dept, desig, manager] = await Promise.all([
    e.branch_id ? db.selectFrom('branches').select(['id', 'name']).where('id', '=', e.branch_id).where('company_id', '=', auth.companyId).executeTakeFirst() : null,
    e.department_id ? db.selectFrom('departments').select(['id', 'name']).where('id', '=', e.department_id).where('company_id', '=', auth.companyId).executeTakeFirst() : null,
    e.designation_id ? db.selectFrom('designations').select(['id', 'title']).where('id', '=', e.designation_id).where('company_id', '=', auth.companyId).executeTakeFirst() : null,
    e.manager_id ? db.selectFrom('employees').select(['id', 'first_name', 'last_name', 'employee_code']).where('id', '=', e.manager_id).where('company_id', '=', auth.companyId).executeTakeFirst() : null,
  ]);

  let sensitive: EmployeeDetail['sensitive'] = null;
  if (canSeeSensitive(auth, e.id)) {
    const contacts = await db.selectFrom('emergency_contacts').select(['name', 'relationship', 'phone'])
      .where('employee_id', '=', e.id).where('company_id', '=', auth.companyId).orderBy('sort_order').execute();
    sensitive = {
      personalEmail: e.personal_email, personalPhone: e.personal_phone, dateOfBirth: e.date_of_birth, gender: e.gender,
      addressLine: e.address_line, city: e.city, state: e.state, postalCode: e.postal_code, emergencyContacts: contacts,
    };
    if (auth.employeeId !== e.id) {
      await writeAudit(db, req, { action: 'employee.sensitive_viewed', entityType: 'employee', entityId: e.id });
    }
  }

  return {
    id: e.id, version: e.version, employeeCode: e.employee_code, firstName: e.first_name, lastName: e.last_name,
    fullName: fullName(e), workEmail: e.work_email, workPhone: e.work_phone,
    branch: branch ?? null, department: dept ?? null, designation: desig ?? null,
    manager: manager ? { id: manager.id, fullName: fullName(manager), employeeCode: manager.employee_code } : null,
    employmentType: e.employment_type, status: e.status, dateOfJoining: e.date_of_joining,
    probationEndDate: e.probation_end_date, confirmationDate: e.confirmation_date, exitDate: e.exit_date,
    exitReason: e.exit_reason, createdAt: new Date(e.created_at).toISOString(), updatedAt: new Date(e.updated_at).toISOString(),
    sensitive,
    canEdit: auth.permissions.has('employee.update') && auth.employeeScope === 'company',
  };
}

function assertSensitiveWriteAllowed(auth: AuthContext, body: Record<string, unknown>) {
  const touched = SENSITIVE_INPUT_KEYS.filter((k) => body[k] !== undefined);
  if (touched.length && !auth.permissions.has('employee.sensitive.update')) {
    throw forbidden('You do not have permission to change personal details.');
  }
}

export async function employeeRoutes(app: FastifyInstance) {
  const { db } = app;

  app.get('/api/employees', async (req): Promise<Paginated<EmployeeSummary>> => {
    const auth = requirePermission(req, 'employee.read');
    const q = parse(employeeListQuerySchema, req.query);

    let base = db.selectFrom('employees as e')
      .leftJoin('departments as d', 'd.id', 'e.department_id')
      .leftJoin('designations as g', 'g.id', 'e.designation_id')
      .leftJoin('branches as b', 'b.id', 'e.branch_id')
      .where(employeeScopeFilter(auth));
    if (q.search) {
      const term = `%${escapeLike(q.search.toLowerCase())}%`;
      base = base.where((eb) => eb.or([
        eb(sql`lower(e.first_name || ' ' || e.last_name)`, 'like', term),
        eb(sql`lower(e.employee_code)`, 'like', term),
        eb(sql`lower(e.work_email::text)`, 'like', term),
      ]));
    }
    if (q.departmentId) base = base.where('e.department_id', '=', q.departmentId);
    if (q.branchId) base = base.where('e.branch_id', '=', q.branchId);
    if (q.status) base = base.where('e.status', '=', q.status);
    if (q.employmentType) base = base.where('e.employment_type', '=', q.employmentType);

    const sortExpr = {
      name: sql`lower(e.first_name || ' ' || e.last_name)`,
      employeeCode: sql`e.employee_code`,
      dateOfJoining: sql`e.date_of_joining`,
      status: sql`e.status`,
    }[q.sort];

    const [{ total }, rows] = await Promise.all([
      base.select(sql<number>`count(*)::int`.as('total')).executeTakeFirstOrThrow(),
      base.select([
        'e.id', 'e.employee_code', 'e.first_name', 'e.last_name', 'e.work_email', 'e.status', 'e.employment_type',
        'e.date_of_joining', 'd.name as department_name', 'g.title as designation_title', 'b.name as branch_name',
      ])
        .orderBy(sortExpr, q.order).orderBy('e.id')
        .limit(q.pageSize).offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);

    return {
      page: q.page, pageSize: q.pageSize, total,
      items: rows.map((r) => ({
        id: r.id, employeeCode: r.employee_code, fullName: fullName(r), workEmail: r.work_email,
        departmentName: r.department_name, designationTitle: r.designation_title, branchName: r.branch_name,
        status: r.status, employmentType: r.employment_type, dateOfJoining: r.date_of_joining,
      })),
    };
  });

  app.get('/api/employees/:id', async (req) => {
    const auth = requirePermission(req, 'employee.read');
    const { id } = parse(idParam, req.params);
    return loadDetail(db, auth, id, req);
  });

  app.post('/api/employees', async (req, reply) => {
    const auth = requirePermission(req, 'employee.create');
    const raw = (req.body ?? {}) as Record<string, unknown>;
    assertSensitiveWriteAllowed(auth, raw);
    const input = parse(employeeCreateSchema, raw);
    await assertReferences(db, auth.companyId, input);

    const id = await db.transaction().execute(async (trx) => {
      const row = await trx.insertInto('employees').values({
        company_id: auth.companyId,
        employee_code: input.employeeCode.toUpperCase(),
        first_name: input.firstName, last_name: input.lastName,
        work_email: input.workEmail ?? null, work_phone: input.workPhone ?? null,
        branch_id: input.branchId ?? null, department_id: input.departmentId ?? null,
        designation_id: input.designationId ?? null, manager_id: input.managerId ?? null,
        employment_type: input.employmentType, status: input.status,
        date_of_joining: input.dateOfJoining, probation_end_date: input.probationEndDate ?? null,
        confirmation_date: input.confirmationDate ?? null, exit_date: input.exitDate ?? null, exit_reason: input.exitReason ?? null,
        personal_email: input.personalEmail ?? null, personal_phone: input.personalPhone ?? null,
        date_of_birth: input.dateOfBirth ?? null, gender: input.gender ?? null, address_line: input.addressLine ?? null,
        city: input.city ?? null, state: input.state ?? null, postal_code: input.postalCode ?? null,
        created_by: auth.user.id, updated_by: auth.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      if (input.emergencyContacts?.length) {
        await trx.insertInto('emergency_contacts').values(input.emergencyContacts.map((c, i) => ({
          company_id: auth.companyId, employee_id: row.id, name: c.name, relationship: c.relationship, phone: c.phone, sort_order: i,
        }))).execute();
      }
      await trx.insertInto('employment_events').values({
        company_id: auth.companyId, employee_id: row.id, event_type: 'JOINED', effective_date: input.dateOfJoining,
        details: JSON.stringify({ status: input.status, employmentType: input.employmentType }), created_by: auth.user.id,
      }).execute();
      return row.id;
    });

    await writeAudit(db, req, {
      action: 'employee.created', entityType: 'employee', entityId: id,
      changedFields: Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] != null),
    });
    return reply.code(201).send({ id });
  });

  app.patch('/api/employees/:id', async (req) => {
    const auth = requirePermission(req, 'employee.update');
    // Phase 1: only company-scoped roles (HR) edit employee master data.
    if (auth.employeeScope !== 'company') throw forbidden();
    const { id } = parse(idParam, req.params);
    const raw = (req.body ?? {}) as Record<string, unknown>;
    assertSensitiveWriteAllowed(auth, raw);
    const input = parse(employeeUpdateSchema, raw);

    const before = await findScopedEmployee(db, auth, id);
    if (!before) throw notFound('Employee not found');
    if (before.version !== input.version) {
      throw conflict('This record was changed by someone else. Reload to see the latest version.');
    }

    // Validate the merged record.
    const merged = {
      status: input.status ?? before.status,
      exitDate: input.exitDate !== undefined ? input.exitDate : before.exit_date,
      dateOfJoining: input.dateOfJoining ?? before.date_of_joining,
    };
    if (merged.status === 'EXITED' && !merged.exitDate) throw badRequest('Exit date is required for exited employees.', { exitDate: 'Required when status is Exited' });
    if (merged.exitDate && merged.exitDate < merged.dateOfJoining) throw badRequest('Exit date cannot be before joining date.', { exitDate: 'Before joining date' });
    await assertReferences(db, auth.companyId, input, id);

    const patch: EmployeeUpdate = {};
    const changed: string[] = [];
    for (const [key, column] of Object.entries(INPUT_TO_COLUMN)) {
      const value = (input as Record<string, unknown>)[key];
      if (value === undefined) continue;
      const normalised = key === 'employeeCode' && typeof value === 'string' ? value.toUpperCase() : value;
      if ((before as Record<string, unknown>)[column] !== normalised) {
        (patch as Record<string, unknown>)[column] = normalised;
        changed.push(key);
      }
    }
    if (input.emergencyContacts) changed.push('emergencyContacts');
    if (!changed.length) return loadDetail(db, auth, id, req);

    await db.transaction().execute(async (trx) => {
      const res = await trx.updateTable('employees')
        .set({ ...patch, version: sql`version + 1`, updated_by: auth.user.id })
        .where('id', '=', id).where('company_id', '=', auth.companyId).where('version', '=', input.version)
        .executeTakeFirst();
      if (Number(res.numUpdatedRows) !== 1) throw conflict('This record was changed by someone else. Reload to see the latest version.');

      if (input.emergencyContacts) {
        await trx.deleteFrom('emergency_contacts').where('employee_id', '=', id).where('company_id', '=', auth.companyId).execute();
        if (input.emergencyContacts.length) {
          await trx.insertInto('emergency_contacts').values(input.emergencyContacts.map((c, i) => ({
            company_id: auth.companyId, employee_id: id, name: c.name, relationship: c.relationship, phone: c.phone, sort_order: i,
          }))).execute();
        }
      }

      // Lifecycle timeline events for organisational changes (non-sensitive).
      const events: { type: string; details: Record<string, unknown> }[] = [];
      const lookupName = async (table: 'departments' | 'branches', v: string | null) =>
        v ? (await trx.selectFrom(table).select('name').where('id', '=', v).executeTakeFirst())?.name ?? null : null;
      if ('department_id' in patch) events.push({ type: 'TRANSFER', details: {
        from: await lookupName('departments', before.department_id), to: await lookupName('departments', patch.department_id ?? null) } });
      if ('branch_id' in patch) events.push({ type: 'BRANCH_TRANSFER', details: {
        from: await lookupName('branches', before.branch_id), to: await lookupName('branches', patch.branch_id ?? null) } });
      if ('designation_id' in patch) {
        const t = async (v: string | null) => v ? (await trx.selectFrom('designations').select('title').where('id', '=', v).executeTakeFirst())?.title ?? null : null;
        events.push({ type: 'DESIGNATION_CHANGE', details: { from: await t(before.designation_id), to: await t(patch.designation_id ?? null) } });
      }
      if ('manager_id' in patch) {
        const m = async (v: string | null) => {
          if (!v) return null;
          const r = await trx.selectFrom('employees').select(['first_name', 'last_name']).where('id', '=', v).executeTakeFirst();
          return r ? fullName(r) : null;
        };
        events.push({ type: 'MANAGER_CHANGE', details: { from: await m(before.manager_id), to: await m(patch.manager_id ?? null) } });
      }
      if ('status' in patch) events.push({ type: patch.status === 'EXITED' ? 'EXIT' : 'STATUS_CHANGE', details: { from: before.status, to: patch.status } });
      if (events.length) {
        await trx.insertInto('employment_events').values(events.map((ev) => ({
          company_id: auth.companyId, employee_id: id, event_type: ev.type,
          effective_date: ev.type === 'EXIT' && merged.exitDate ? merged.exitDate : today(),
          details: JSON.stringify(ev.details), created_by: auth.user.id,
        }))).execute();
      }
    });

    await writeAudit(db, req, { action: 'employee.updated', entityType: 'employee', entityId: id, changedFields: changed });
    return loadDetail(db, auth, id, req);
  });

  app.get('/api/employees/:id/timeline', async (req): Promise<TimelineEvent[]> => {
    const auth = requirePermission(req, 'employee.read');
    const { id } = parse(idParam, req.params);
    if (!(await findScopedEmployee(db, auth, id))) throw notFound('Employee not found');
    const rows = await db.selectFrom('employment_events as ev')
      .leftJoin('users as u', 'u.id', 'ev.created_by')
      .select(['ev.id', 'ev.event_type', 'ev.effective_date', 'ev.details', 'ev.created_at', 'u.full_name'])
      .where('ev.employee_id', '=', id).where('ev.company_id', '=', auth.companyId)
      .orderBy('ev.effective_date', 'desc').orderBy('ev.created_at', 'desc').limit(200).execute();
    return rows.map((r) => ({
      id: r.id, eventType: r.event_type, effectiveDate: r.effective_date, actorName: r.full_name,
      createdAt: new Date(r.created_at).toISOString(), summary: summarise(r.event_type, r.details),
    }));
  });
}

const STATUS_WORDS: Record<string, string> = {
  ACTIVE: 'Active', PROBATION: 'Probation', NOTICE_PERIOD: 'Notice period', INACTIVE: 'Inactive', EXITED: 'Exited',
};
function summarise(type: string, d: Record<string, unknown>): string {
  const from = (d.from as string | null) ?? '—';
  const to = (d.to as string | null) ?? '—';
  switch (type) {
    case 'JOINED': return 'Joined the company';
    case 'TRANSFER': return `Department changed from ${from} to ${to}`;
    case 'BRANCH_TRANSFER': return `Location changed from ${from} to ${to}`;
    case 'DESIGNATION_CHANGE': return `Designation changed from ${from} to ${to}`;
    case 'MANAGER_CHANGE': return `Reporting manager changed from ${from} to ${to}`;
    case 'STATUS_CHANGE': return `Status changed from ${STATUS_WORDS[from] ?? from} to ${STATUS_WORDS[to] ?? to}`;
    case 'EXIT': return 'Exited the company';
    default: return type;
  }
}

export { SENSITIVE_COLUMNS };
