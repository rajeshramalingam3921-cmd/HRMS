import type { DB } from '../db/index.js';
import { sql, type ExpressionBuilder, type Expression, type SqlBool } from 'kysely';
import type { Database } from '../db/types.js';
import type { Permission } from '@peopleos/shared';
import type { AuthContext } from './plugin.js';

type EmpEB = ExpressionBuilder<Database & { e: Database['employees'] }, 'e'>;

/**
 * Row-level filter for employee records, derived from the caller's role scope.
 * ALWAYS combined with `e.company_id = auth.companyId` (tenant isolation).
 * Callers must alias the employees table as `e`.
 */
export function employeeScopeFilter(auth: AuthContext & { companyId: string }) {
  return (eb: EmpEB): Expression<SqlBool> => {
    const tenant = eb('e.company_id', '=', auth.companyId);
    const self = auth.employeeId ? eb('e.id', '=', auth.employeeId) : sql<SqlBool>`false`;
    switch (auth.employeeScope) {
      case 'company':
        return tenant;
      case 'department':
        return eb.and([
          tenant,
          auth.departmentId ? eb.or([eb('e.department_id', '=', auth.departmentId), self]) : self,
        ]);
      case 'team': {
        if (!auth.employeeId) return sql<SqlBool>`false`;
        const reports = sql<string>`(
          WITH RECURSIVE reports AS (
            SELECT id FROM employees WHERE company_id = ${auth.companyId} AND manager_id = ${auth.employeeId}
            UNION
            SELECT c.id FROM employees c JOIN reports r ON c.manager_id = r.id WHERE c.company_id = ${auth.companyId}
          ) SELECT id FROM reports)`;
        return eb.and([tenant, eb.or([self, sql<SqlBool>`e.id IN ${reports}`])]);
      }
      case 'self':
        return eb.and([tenant, self]);
      default:
        return sql<SqlBool>`false`;
    }
  };
}

/** Sensitive (PII) fields are visible with the permission, or on one's own record. */
export function canSeeSensitive(auth: AuthContext, employeeId: string): boolean {
  return auth.permissions.has('employee.sensitive.read') || auth.employeeId === employeeId;
}


/** Loads an employee only if it is inside the caller's tenant and data scope. */
export async function findEmployeeInScope(db: DB, auth: AuthContext & { companyId: string }, id: string) {
  return db.selectFrom('employees as e')
    .select(['e.id', 'e.user_id', 'e.branch_id', 'e.manager_id', 'e.first_name', 'e.last_name', 'e.employee_code', 'e.status',
      'e.date_of_joining', 'e.exit_date', 'e.shift_id', 'e.department_id'])
    .where('e.id', '=', id).where(employeeScopeFilter(auth)).executeTakeFirst();
}

/**
 * Whether the caller may approve a request raised by `employeeId`.
 * Nobody approves their own request. `manage` permissions are company-wide;
 * `approve` permissions are limited to the caller's data scope.
 */
export async function canDecideFor(db: DB, auth: AuthContext & { companyId: string }, employeeId: string, approve: Permission, manage: Permission) {
  if (auth.employeeId === employeeId) return false;
  if (auth.permissions.has(manage)) return true;
  if (!auth.permissions.has(approve)) return false;
  return !!(await findEmployeeInScope(db, auth, employeeId));
}
