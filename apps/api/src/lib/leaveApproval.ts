import { LEAVE_APPROVAL_KIND_LABELS, type LeaveApprovalStepView } from '@peopleos/shared';
import type { DB } from '../db/index.js';
import type { LeaveApprovalStepConfig, LeaveChainStep } from '../db/types.js';
import { sql, type Expression, type ExpressionBuilder, type SqlBool } from 'kysely';
import type { Database } from '../db/types.js';
import type { AuthContext } from '../auth/plugin.js';
import { canDecideFor, employeeScopeFilter } from '../auth/scope.js';
import { notify, notifyRoles } from './notify.js';

type Scoped = AuthContext & { companyId: string };
export const HR_LEAVE_ROLES = ['HR_ADMIN', 'HR_EXECUTIVE'] as const;

/**
 * Resolve a leave type's configured steps into the chain for one request.
 * - Steps whose minDays exceed the request are left out.
 * - A MANAGER step with no manager goes to HR (marked fallback), as single-step approval always did.
 * - A SKIP_LEVEL step with no manager's manager is left out.
 * - HR is never asked twice in a row.
 */
export async function resolveChain(db: DB, companyId: string, employeeId: string, steps: LeaveApprovalStepConfig[], days: number): Promise<LeaveChainStep[]> {
  const e = await db.selectFrom('employees as e').leftJoin('employees as m', (j) => j.onRef('m.id', '=', 'e.manager_id').on('m.company_id', '=', companyId))
    .select(['e.manager_id', 'm.manager_id as skip_id']).where('e.id', '=', employeeId).where('e.company_id', '=', companyId).executeTakeFirstOrThrow();
  const chain: LeaveChainStep[] = [];
  for (const s of steps) {
    if (s.minDays > days) continue;
    if (s.kind === 'MANAGER') chain.push(e.manager_id ? { kind: 'MANAGER', approverEmployeeId: e.manager_id } : { kind: 'HR', fallback: true });
    else if (s.kind === 'SKIP_LEVEL') { if (e.skip_id && e.skip_id !== employeeId) chain.push({ kind: 'SKIP_LEVEL', approverEmployeeId: e.skip_id }); }
    else chain.push({ kind: 'HR' });
  }
  const out = chain.filter((s, i) => !(s.kind === 'HR' && chain[i - 1]?.kind === 'HR'));
  return out.length ? out : [{ kind: 'HR', fallback: true }];
}

/** Whether the caller may decide the request's current step. Same people may not decide two steps. */
export async function canDecideStep(db: DB, auth: Scoped, r: { id: string; employee_id: string; status: string; approval_chain: LeaveChainStep[] | null; current_step: number }, priorDeciders: string[]) {
  if (r.status !== 'PENDING' || r.employee_id === auth.employeeId) return false;
  if (priorDeciders.includes(auth.user.id)) return false;
  const step = (r.approval_chain ?? [{ kind: 'MANAGER' }])[r.current_step];
  if (!step) return false;
  const manage = auth.permissions.has('leave.manage');
  switch (step.kind) {
    case 'MANAGER': return canDecideFor(db, auth, r.employee_id, 'leave.approve', 'leave.manage');
    case 'SKIP_LEVEL': return manage || (auth.permissions.has('leave.approve') && !!auth.employeeId && auth.employeeId === step.approverEmployeeId);
    case 'HR': return manage;
  }
}

/** Tell whoever decides `step` that a request is waiting. In-app notifications only. */
export async function notifyStep(db: DB, companyId: string, step: LeaveChainStep, n: { type: string; title: string; body?: string; link: string }) {
  if (step.approverEmployeeId) {
    const u = await db.selectFrom('employees').select('user_id').where('id', '=', step.approverEmployeeId).where('company_id', '=', companyId).executeTakeFirst();
    if (u?.user_id) return notify(db, { companyId, userId: u.user_id, ...n });
  }
  return notifyRoles(db, companyId, [...HR_LEAVE_ROLES], n);
}

/** Per-step view of each request's chain, with decisions and named approvers. */
export async function stepViews(db: DB, companyId: string, rows: { id: string; status: string; approval_chain: LeaveChainStep[] | null; current_step: number }[]) {
  const out = new Map<string, LeaveApprovalStepView[]>();
  const ids = rows.filter((r) => r.approval_chain).map((r) => r.id);
  if (!ids.length) return out;
  const decisions = await db.selectFrom('leave_approvals as a').innerJoin('users as u', 'u.id', 'a.decided_by')
    .select(['a.request_id', 'a.step', 'a.decision', 'a.note', 'a.created_at', 'u.full_name'])
    .where('a.company_id', '=', companyId).where('a.request_id', 'in', ids).execute();
  const empIds = [...new Set(rows.flatMap((r) => (r.approval_chain ?? []).map((s) => s.approverEmployeeId).filter((x): x is string => !!x)))];
  const names = new Map((empIds.length ? await db.selectFrom('employees').select(['id', 'first_name', 'last_name'])
    .where('company_id', '=', companyId).where('id', 'in', empIds).execute() : []).map((e) => [e.id, `${e.first_name} ${e.last_name}`.trim()]));
  for (const r of rows) {
    if (!r.approval_chain) continue;
    out.set(r.id, r.approval_chain.map((s, i) => {
      const d = decisions.find((x) => x.request_id === r.id && x.step === i);
      const state: LeaveApprovalStepView['state'] = d ? d.decision
        : r.status === 'PENDING' ? (i === r.current_step ? 'WAITING' : 'UPCOMING') : 'SKIPPED';
      return {
        step: i, kind: s.kind, approverName: s.approverEmployeeId ? names.get(s.approverEmployeeId) ?? null : null, fallback: !!s.fallback,
        state, decidedBy: d?.full_name ?? null, decidedAt: d ? new Date(d.created_at).toISOString() : null, note: d?.note ?? null,
      };
    }));
  }
  return out;
}

export const stepLabel = (s: LeaveChainStep, name?: string | null) => `${LEAVE_APPROVAL_KIND_LABELS[s.kind]}${name ? ` (${name})` : ''}`;

type ReqEB = ExpressionBuilder<Database & { r: Database['leave_requests']; e: Database['employees'] }, 'r' | 'e'>;

/**
 * Pending requests whose current step the caller may decide (query must alias leave_requests `r`
 * and employees `e`): manager steps in their data scope, skip-level steps naming them, any step
 * with leave.manage; never their own and never one where they decided an earlier step.
 */
export function awaitingCaller(auth: Scoped) {
  return (eb: ReqEB): Expression<SqlBool> => {
    const kind = sql<string>`coalesce(r.approval_chain -> r.current_step ->> 'kind', 'MANAGER')`;
    const notDecided = sql<SqlBool>`NOT EXISTS (SELECT 1 FROM leave_approvals a WHERE a.request_id = r.id AND a.decided_by = ${auth.user.id})`;
    const notOwn = auth.employeeId ? eb('r.employee_id', '<>', auth.employeeId) : sql<SqlBool>`true`;
    const base = [eb('r.company_id', '=', auth.companyId), eb('r.status', '=', 'PENDING'), notDecided, notOwn];
    if (auth.permissions.has('leave.manage')) return eb.and(base);
    if (!auth.permissions.has('leave.approve')) return sql<SqlBool>`false`;
    return eb.and([...base, eb.or([
      eb.and([eb(kind, '=', 'MANAGER'), employeeScopeFilter(auth)(eb as never)]),
      auth.employeeId ? eb.and([eb(kind, '=', 'SKIP_LEVEL'), eb(sql<string>`r.approval_chain -> r.current_step ->> 'approverEmployeeId'`, '=', auth.employeeId)]) : sql<SqlBool>`false`,
    ])]);
  };
}
