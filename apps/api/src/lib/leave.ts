import { sql } from 'kysely';
import type { DB } from '../db/index.js';

const num = (v: string | number | null | undefined) => Number(v ?? 0);
const round2 = (n: number) => Math.round(n * 100) / 100;
const floorHalf = (n: number) => Math.floor(n * 2) / 2;

/**
 * Credits leave entitlements for a year. Idempotent: each credit has a unique (kind, period) per employee
 * and type, so re-running only adds what is missing (a new month's accrual, new joiners).
 * Carries forward the previous year's unused balance up to each type's cap; the previous year is closed
 * with a single debit of its whole remaining balance so it nets to zero.
 */
export async function runAllocations(db: DB, companyId: string, year: number, today: string, userId: string | null) {
  const curYear = Number(today.slice(0, 4));
  const curMonth = Number(today.slice(5, 7));
  const types = await db.selectFrom('leave_types').selectAll().where('company_id', '=', companyId).where('is_active', '=', true).where('accrual', '<>', 'NONE').execute();
  const emps = await db.selectFrom('employees').select(['id', 'date_of_joining', 'exit_date'])
    .where('company_id', '=', companyId).where('status', '<>', 'EXITED').where('date_of_joining', '<=', `${year}-12-31`).execute();
  let inserted = 0;
  await db.transaction().execute(async (trx) => {
    const credit = async (values: { employee_id: string; leave_type_id: string; year: number; kind: 'GRANT' | 'ACCRUAL' | 'CARRY_FORWARD' | 'LAPSE'; period: string; amount: number; note: string }) => {
      if (values.amount === 0) return;
      const r = await trx.insertInto('leave_ledger').values({ ...values, company_id: companyId, created_by: userId })
        .onConflict((oc) => oc.columns(['employee_id', 'leave_type_id', 'kind', 'period']).where('kind', 'in', ['GRANT', 'ACCRUAL', 'CARRY_FORWARD', 'LAPSE']).doNothing())
        .executeTakeFirst();
      inserted += Number(r.numInsertedOrUpdatedRows ?? 0);
    };
    for (const t of types) {
      const ent = num(t.annual_entitlement);
      const cap = num(t.carry_forward_max);
      for (const e of emps) {
        // Carry forward from the previous year (only if that year has ledger activity).
        const prev = await trx.selectFrom('leave_ledger').select([sql<string>`coalesce(sum(amount),0)`.as('bal'), sql<number>`count(*)::int`.as('n')])
          .where('employee_id', '=', e.id).where('leave_type_id', '=', t.id).where('year', '=', year - 1).executeTakeFirstOrThrow();
        const prevBal = round2(num(prev.bal));
        if (prev.n > 0 && prevBal > 0) {
          const cf = Math.min(prevBal, cap);
          await credit({ employee_id: e.id, leave_type_id: t.id, year, kind: 'CARRY_FORWARD', period: String(year), amount: cf, note: `Carried forward from ${year - 1}` });
          await credit({ employee_id: e.id, leave_type_id: t.id, year: year - 1, kind: 'LAPSE', period: String(year - 1), amount: -round2(prevBal), note: `Year-end close of ${year - 1}: ${cf} carried forward, ${round2(prevBal - cf)} lapsed` });
        }
        const joinYear = Number(e.date_of_joining.slice(0, 4));
        const startMonth = joinYear === year ? Number(e.date_of_joining.slice(5, 7)) : 1;
        if (t.accrual === 'ANNUAL') {
          const months = 12 - startMonth + 1;
          await credit({ employee_id: e.id, leave_type_id: t.id, year, kind: 'GRANT', period: String(year),
            amount: floorHalf((ent * months) / 12), note: months < 12 ? `Annual grant, prorated for ${months} months` : 'Annual grant' });
        } else {
          const lastMonth = year < curYear ? 12 : year === curYear ? curMonth : 0;
          for (let m = startMonth; m <= lastMonth; m++) {
            await credit({ employee_id: e.id, leave_type_id: t.id, year, kind: 'ACCRUAL', period: `${year}-${String(m).padStart(2, '0')}`,
              amount: round2(ent / 12), note: 'Monthly accrual' });
          }
        }
      }
    }
  });
  return { entriesCreated: inserted, employees: emps.length, leaveTypes: types.length };
}
