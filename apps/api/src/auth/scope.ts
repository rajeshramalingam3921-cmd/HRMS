import { sql, type ExpressionBuilder, type Expression, type SqlBool } from 'kysely';
import type { Database } from '../db/types.js';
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
