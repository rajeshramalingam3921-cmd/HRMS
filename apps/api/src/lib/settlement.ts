/**
 * Full-and-final settlement: computed lines, integer paise only.
 *
 * Only two things are computed, each with its inputs kept in the line's basis:
 *  - salary for the exit month, when no payroll run (other than a cancelled one) includes the
 *    employee for that month — same proration as payroll, loss of pay from approved unpaid leave;
 *  - leave encashment for leave types the preparer chooses, on the pay components and day
 *    divisor the preparer chooses (company policy, recorded on the statement).
 * Gratuity, notice pay or recovery, bonus, loans and TDS depend on eligibility and policy that a
 * person must confirm, so they are entered as manual lines.
 */
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { buildDays } from './attendance.js';
import { calculateEmployee, mulDiv } from './payroll.js';

type DB = Kysely<Database>;
export interface SettlementInputs { encashment: { leaveTypeIds: string[]; basisComponentIds: string[]; divisor: number } | null }
export interface ComputedLine { kind: 'EARNING' | 'DEDUCTION'; code: string; label: string; amount: number; basis: Record<string, unknown> }

const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;

export async function computeSettlement(db: DB, companyId: string, employeeId: string, lastWorkingDay: string, inputs: SettlementInputs) {
  const lines: ComputedLine[] = [];
  const warnings: string[] = [];
  const emp = await db.selectFrom('employees').select(['date_of_joining']).where('company_id', '=', companyId).where('id', '=', employeeId).executeTakeFirstOrThrow();
  const period = lastWorkingDay.slice(0, 7);
  const [y, m] = period.split('-').map(Number) as [number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();

  const rev = await db.selectFrom('compensation_revisions').select(['id']).where('company_id', '=', companyId).where('employee_id', '=', employeeId)
    .where('effective_from', '<=', lastWorkingDay).orderBy('effective_from', 'desc').limit(1).executeTakeFirst();
  const structure = rev ? await db.selectFrom('compensation_lines as l').innerJoin('salary_components as c', 'c.id', 'l.component_id')
    .select(['c.id', 'c.code', 'c.name', 'c.kind', 'c.is_pf_wage', 'c.prorate', 'c.sort_order', 'l.monthly_paise']).where('l.revision_id', '=', rev.id)
    .orderBy('c.sort_order').execute() : [];
  if (!rev) warnings.push('The employee has no compensation record, so salary and encashment could not be computed.');

  // ---- salary for the exit month
  const covering = await db.selectFrom('payroll_runs as r').innerJoin('payroll_run_employees as re', 're.run_id', 'r.id')
    .select(['r.period', 'r.status']).where('r.company_id', '=', companyId).where('re.employee_id', '=', employeeId)
    .where('r.period', '=', period).where('r.status', '<>', 'CANCELLED').executeTakeFirst();
  if (covering) {
    warnings.push(`Salary for ${period} is in the ${covering.status.toLowerCase()} payroll run for that month, so it is not repeated here.`);
  } else if (rev) {
    const from = emp.date_of_joining > `${period}-01` ? emp.date_of_joining : `${period}-01`;
    const employedDays = from <= lastWorkingDay ? dayDiff(from, lastWorkingDay) : 0;
    const days = employedDays ? await buildDays(db, companyId, employeeId, from, lastWorkingDay) : [];
    const lopDays = days.reduce((s, d) => s + d.unpaidLeaveFraction, 0);
    const calc = calculateEmployee({
      daysInPeriod: daysInMonth, employedDays, lopDays, adjustments: [], pf: null, esi: null, pt: null,
      components: structure.map((c) => ({ code: c.code, name: c.name, kind: c.kind, monthly: c.monthly_paise, isPfWage: c.is_pf_wage, prorate: c.prorate })),
    });
    for (const l of calc.lines) {
      if (l.kind === 'EMPLOYER' || l.amount === 0) continue;
      lines.push({ kind: l.kind, code: l.code, label: `${l.label} (${period}, ${employedDays} day${employedDays === 1 ? '' : 's'})`, amount: l.amount,
        basis: { ...l.basis, period, from, to: lastWorkingDay, lopDays } });
    }
    const unapproved = await db.selectFrom('payroll_runs').select('period').where('company_id', '=', companyId).where('period', '<', period)
      .where('status', 'in', ['DRAFT', 'CALCULATED']).execute();
    if (unapproved.length) warnings.push(`Payroll runs not yet approved: ${unapproved.map((r) => r.period).join(', ')}. Check the employee is paid for those months.`);
    warnings.push('PF, ESI and professional tax on the final salary are not calculated here; add them as deductions if they apply.');
  }

  // ---- leave encashment (policy inputs chosen by the preparer)
  if (inputs.encashment && rev) {
    const { leaveTypeIds, basisComponentIds, divisor } = inputs.encashment;
    const chosen = structure.filter((c) => basisComponentIds.includes(c.id) && c.kind === 'EARNING');
    if (chosen.length !== basisComponentIds.length) warnings.push('Some chosen encashment components are not earnings in the employee\'s structure and were left out.');
    const basisMonthly = chosen.reduce((s, c) => s + c.monthly_paise, 0);
    const year = Number(lastWorkingDay.slice(0, 4));
    const types = await db.selectFrom('leave_types').select(['id', 'code', 'name']).where('company_id', '=', companyId).where('id', 'in', leaveTypeIds).execute();
    for (const t of types) {
      const bal = await db.selectFrom('leave_ledger').select((eb) => eb.fn.coalesce(eb.fn.sum<string>('amount'), eb.val('0')).as('total'))
        .where('company_id', '=', companyId).where('employee_id', '=', employeeId).where('leave_type_id', '=', t.id).where('year', '=', year).executeTakeFirst();
      const balance = Number(bal?.total ?? 0);
      if (balance < 0) { warnings.push(`${t.name} balance is ${balance} days. Add a recovery line if your policy requires one.`); continue; }
      if (balance === 0) continue;
      const hundredths = Math.round(balance * 100);
      const amount = mulDiv(basisMonthly, hundredths, divisor * 100);
      const code = `ENC_${t.code.toUpperCase().replace(/[^A-Z0-9_]/g, '')}`.slice(0, 16);
      lines.push({ kind: 'EARNING', code, label: `Leave encashment: ${t.name} (${balance} days)`, amount,
        basis: { method: 'basis monthly × balance days ÷ divisor', leaveType: t.name, year, balanceDays: balance, basisMonthly, components: chosen.map((c) => c.code), divisor } });
    }
    if (types.length !== leaveTypeIds.length) warnings.push('Some chosen leave types were not found.');
  }
  warnings.push('Gratuity, notice-period pay or recovery, bonus, loans and income tax are not computed. Add them as manual lines after checking eligibility and policy.');
  return { lines, warnings };
}
