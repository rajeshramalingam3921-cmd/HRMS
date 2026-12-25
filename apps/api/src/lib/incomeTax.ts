/**
 * Income tax (TDS) worksheet — integer paise, no built-in tax figures.
 *
 * Slab rates, standard deduction, rebate, cess and deduction caps come from the company's
 * income_tax_rule_sets row for the financial year and regime. A rule set is attested against an
 * official source by a second person; the worksheet reports whether the one it used is verified.
 *
 * The result is a *suggestion*. Payroll staff review it and choose to add it to a payroll run as
 * an ordinary deduction adjustment (code TDS), which then flows through calculation, approval
 * by another person and locking like any other adjustment.
 */
import type { Kysely } from 'kysely';
import type { TaxRuleParams, TaxWorksheet } from '@peopleos/shared';
import type { Database } from '../db/types.js';
import { mulDiv, roundPaise } from './payroll.js';

export const TDS_CODE = 'TDS';

export function financialYearOf(period: string) {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  return { fy: `${start}-${String((start + 1) % 100).padStart(2, '0')}`, firstPeriod: `${start}-04`, lastPeriod: `${start + 1}-03` };
}

/** Inclusive count of months from period a to period b (both YYYY-MM). */
export function monthsBetween(a: string, b: string) {
  return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7)) + 1;
}

export interface TaxComputation {
  slabs: { from: number; upTo: number | null; rate: number; tax: number }[];
  taxBeforeRebate: number;
  rebate: number;
  cess: number;
  annualTax: number;
}

/** Tax on a taxable income using a rule set's slabs, rebate (with optional marginal relief) and cess. */
export function computeTax(taxable: number, p: TaxRuleParams): TaxComputation {
  const income = Math.max(0, taxable);
  const slabs: TaxComputation['slabs'] = [];
  let from = 0;
  let before = 0;
  for (const s of p.slabs) {
    const upper = s.upTo ?? Number.MAX_SAFE_INTEGER;
    const portion = Math.max(0, Math.min(income, upper) - from);
    const tax = portion > 0 ? mulDiv(portion, s.rate, 10_000) : 0;
    slabs.push({ from, upTo: s.upTo, rate: s.rate, tax });
    before += tax;
    from = upper;
  }
  let rebate = 0;
  if (p.rebate) {
    if (income <= p.rebate.incomeLimit) rebate = Math.min(before, p.rebate.maxRebate);
    else if (p.rebate.marginalRelief) {
      const excess = income - p.rebate.incomeLimit;
      if (before > excess) rebate = before - excess;
    }
  }
  const after = before - rebate;
  const cess = p.cess ? mulDiv(after, p.cess, 10_000) : 0;
  return { slabs, taxBeforeRebate: before, rebate, cess, annualTax: roundPaise(after + cess, p.roundTo) };
}

type DB = Kysely<Database>;

/**
 * Builds the worksheet for one employee for the pay period `period`.
 * Actual pay comes from approved or locked payroll runs earlier in the financial year; the
 * current month comes from this period's calculated run if there is one, otherwise from the
 * compensation structure; later months are projected from the current structure.
 */
export async function buildWorksheet(db: DB, companyId: string, employeeId: string, period: string): Promise<TaxWorksheet> {
  const { fy, firstPeriod, lastPeriod } = financialYearOf(period);
  const emp = await db.selectFrom('employees').select(['id', 'first_name', 'last_name', 'employee_code', 'exit_date', 'date_of_joining'])
    .where('company_id', '=', companyId).where('id', '=', employeeId).executeTakeFirstOrThrow();
  const warnings: string[] = [];
  const ws: TaxWorksheet = {
    employee: { id: emp.id, fullName: `${emp.first_name} ${emp.last_name}`, employeeCode: emp.employee_code },
    financialYear: fy, period, regime: 'NEW', regimeSource: 'DEFAULT', ruleSet: null, declarationStatus: 'NONE',
    income: [], grossIncome: 0, deductions: [], taxableIncome: 0, slabs: [], taxBeforeRebate: 0, rebate: 0, cess: 0, annualTax: 0,
    tdsToDate: 0, remainingMonths: 0, suggestedMonthlyTds: 0, blockedReason: null, warnings,
  };

  // ---- regime and rule set
  const decl = await db.selectFrom('tax_declarations').selectAll().where('company_id', '=', companyId)
    .where('employee_id', '=', employeeId).where('financial_year', '=', fy).executeTakeFirst();
  const sets = await db.selectFrom('income_tax_rule_sets').selectAll().where('company_id', '=', companyId).where('financial_year', '=', fy).execute();
  const def = sets.find((s) => s.is_default);
  ws.declarationStatus = decl?.status ?? 'NONE';
  if (decl && decl.status !== 'REJECTED') {
    ws.regime = decl.regime;
    ws.regimeSource = 'DECLARATION';
    if (decl.status === 'SUBMITTED') warnings.push('The tax declaration has not been verified yet, so its deductions and previous-employer figures are not used.');
  } else {
    if (decl?.status === 'REJECTED') warnings.push('The tax declaration was rejected; the company default regime is used with no deductions.');
    else warnings.push('No tax declaration for this financial year; the company default regime is used with no deductions.');
    if (!def) {
      ws.blockedReason = `No default income-tax rule set is configured for ${fy}.`;
      return ws;
    }
    ws.regime = def.regime;
  }
  const set = sets.find((s) => s.regime === ws.regime);
  if (!set) {
    ws.blockedReason = `No income-tax rule set is configured for ${fy} (${ws.regime === 'OLD' ? 'old' : 'new'} regime).`;
    return ws;
  }
  const p = set.params as unknown as TaxRuleParams;
  ws.ruleSet = { id: set.id, verified: set.verification_status === 'VERIFIED', sourceReference: set.source_reference };
  if (!ws.ruleSet.verified) warnings.push('The income-tax rule set used has not been verified against an official source.');
  const verifiedDecl = decl?.status === 'VERIFIED' ? decl : null;

  // ---- months
  const exitPeriod = emp.exit_date ? emp.exit_date.slice(0, 7) : null;
  const endPeriod = exitPeriod && exitPeriod < lastPeriod ? exitPeriod : lastPeriod;
  if (exitPeriod && exitPeriod < period) {
    ws.blockedReason = `The employee left on ${emp.exit_date}; settle any tax in the full-and-final statement.`;
    return ws;
  }
  ws.remainingMonths = monthsBetween(period, endPeriod);
  if (exitPeriod && exitPeriod <= lastPeriod) warnings.push(`Income is projected only up to the exit month (${exitPeriod}).`);

  // ---- taxable codes
  const nonTaxable = new Set((await db.selectFrom('salary_components').select('code').where('company_id', '=', companyId)
    .where('is_taxable', '=', false).execute()).map((c) => c.code));

  async function actualFor(statuses: ('APPROVED' | 'LOCKED' | 'DRAFT' | 'CALCULATED')[], fromP: string, toP: string, inclusive: boolean) {
    const runs = await db.selectFrom('payroll_runs').select(['id', 'status']).where('company_id', '=', companyId)
      .where('status', 'in', statuses).where('period', '>=', fromP).where('period', inclusive ? '<=' : '<', toP).execute();
    if (!runs.length) return { runs: 0, taxable: 0, tds: 0 };
    const ids = runs.map((r) => r.id);
    const lines = await db.selectFrom('payroll_lines as l').innerJoin('payroll_run_employees as re', 're.id', 'l.run_employee_id')
      .select(['l.kind', 'l.code', 'l.amount_paise']).where('re.employee_id', '=', employeeId).where('l.run_id', 'in', ids).execute();
    const nonTaxAdj = await db.selectFrom('payroll_adjustments').select(['amount_paise']).where('employee_id', '=', employeeId)
      .where('run_id', 'in', ids).where('kind', '=', 'EARNING').where('is_taxable', '=', false).execute();
    const earn = lines.filter((l) => l.kind === 'EARNING' && !nonTaxable.has(l.code)).reduce((s, l) => s + l.amount_paise, 0);
    const exempt = nonTaxAdj.reduce((s, a) => s + a.amount_paise, 0);
    const tds = lines.filter((l) => l.kind === 'DEDUCTION' && l.code === TDS_CODE).reduce((s, l) => s + l.amount_paise, 0);
    const counted = new Set((await db.selectFrom('payroll_run_employees').select('run_id').where('employee_id', '=', employeeId).where('run_id', 'in', ids).execute()).map((r) => r.run_id));
    return { runs: counted.size, taxable: Math.max(0, earn - exempt), tds };
  }

  const past = await actualFor(['APPROVED', 'LOCKED'], firstPeriod, period, false);
  if (past.runs) ws.income.push({ label: `Salary paid (${past.runs} approved or locked run${past.runs === 1 ? '' : 's'} this year)`, amount: past.taxable });
  const joinPeriod = emp.date_of_joining.slice(0, 7);
  const fromPeriod = joinPeriod > firstPeriod ? joinPeriod : firstPeriod;
  const elapsed = fromPeriod < period ? monthsBetween(fromPeriod, period) - 1 : 0;
  if (elapsed > past.runs) warnings.push(`${elapsed - past.runs} earlier month(s) of this financial year have no approved payroll for this employee and count as no income. Add previous-employer or other income to the declaration if that is wrong.`);
  const unfinished = await db.selectFrom('payroll_runs').select('period').where('company_id', '=', companyId)
    .where('status', 'in', ['DRAFT', 'CALCULATED']).where('period', '>=', firstPeriod).where('period', '<', period).execute();
  if (unfinished.length) warnings.push(`Earlier run(s) not yet approved are not counted: ${unfinished.map((r) => r.period).join(', ')}.`);

  // current structure (taxable monthly earnings)
  const periodEnd = `${period}-28`;
  const rev = await db.selectFrom('compensation_revisions').select(['id', 'effective_from']).where('company_id', '=', companyId)
    .where('employee_id', '=', employeeId).where('effective_from', '<=', periodEnd).orderBy('effective_from', 'desc').limit(1).executeTakeFirst();
  if (!rev) {
    ws.blockedReason = 'The employee has no compensation record, so income cannot be projected.';
    return ws;
  }
  const structure = await db.selectFrom('compensation_lines as l').innerJoin('salary_components as c', 'c.id', 'l.component_id')
    .select(['l.monthly_paise', 'c.kind', 'c.is_taxable']).where('l.revision_id', '=', rev.id).execute();
  const monthly = structure.filter((l) => l.kind === 'EARNING' && l.is_taxable).reduce((s, l) => s + l.monthly_paise, 0);

  const current = await actualFor(['DRAFT', 'CALCULATED', 'APPROVED', 'LOCKED'], period, period, true);
  if (current.runs) {
    ws.income.push({ label: `This month's pay (${period}, from the calculated run)`, amount: current.taxable });
  } else {
    ws.income.push({ label: `This month's pay (${period}, from the salary structure)`, amount: monthly, note: 'No calculated run yet; loss of pay and one-time payments are not reflected.' });
  }
  const future = ws.remainingMonths - 1;
  if (future > 0) ws.income.push({ label: `Projected salary for ${future} more month${future === 1 ? '' : 's'}`, amount: monthly * future, note: 'Assumes the current salary structure with no loss of pay.' });

  if (verifiedDecl) {
    if (verifiedDecl.previous_employer_income_paise) ws.income.push({ label: 'Salary from a previous employer this year (declared)', amount: verifiedDecl.previous_employer_income_paise });
    if (verifiedDecl.other_income_paise) ws.income.push({ label: 'Other income (declared)', amount: verifiedDecl.other_income_paise });
  }
  ws.grossIncome = ws.income.reduce((s, l) => s + l.amount, 0);

  // ---- deductions
  const salaryIncome = ws.grossIncome - (verifiedDecl?.other_income_paise ?? 0);
  if (p.standardDeduction) ws.deductions.push({ label: 'Standard deduction', amount: Math.min(p.standardDeduction, Math.max(0, salaryIncome)) });
  if (verifiedDecl) {
    const caps = new Map(p.deductionCaps.map((c) => [c.section, c.cap]));
    const bySection = new Map<string, number>();
    for (const d of verifiedDecl.deductions) bySection.set(d.section, (bySection.get(d.section) ?? 0) + d.amount);
    for (const [section, amount] of bySection) {
      if (!caps.has(section)) { warnings.push(`Section ${section} is not allowed under this regime's rule set and was ignored.`); continue; }
      const cap = caps.get(section) ?? null;
      const allowed = cap === null ? amount : Math.min(cap, amount);
      ws.deductions.push({ label: `Section ${section}`, amount: allowed, note: allowed < amount ? `Declared ${amount / 100}, capped by the rule set` : undefined });
    }
  }
  const totalDeductions = ws.deductions.reduce((s, d) => s + d.amount, 0);
  ws.taxableIncome = Math.max(0, ws.grossIncome - totalDeductions);

  if (p.manualAbove !== null && ws.taxableIncome > p.manualAbove) {
    ws.blockedReason = 'Taxable income is above the limit this rule set handles (surcharge is not calculated). Work out TDS manually.';
    return ws;
  }

  const t = computeTax(ws.taxableIncome, p);
  Object.assign(ws, { slabs: t.slabs, taxBeforeRebate: t.taxBeforeRebate, rebate: t.rebate, cess: t.cess, annualTax: t.annualTax });
  ws.tdsToDate = past.tds + (verifiedDecl?.previous_employer_tds_paise ?? 0);
  const remaining = Math.max(0, ws.annualTax - ws.tdsToDate);
  ws.suggestedMonthlyTds = remaining > 0 ? roundPaise(mulDiv(remaining, 1, ws.remainingMonths), p.roundTo) : 0;
  if (ws.tdsToDate > ws.annualTax) warnings.push('More tax has already been deducted than the projected annual tax.');
  return ws;
}
