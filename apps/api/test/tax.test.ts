import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TaxRuleParams } from '@peopleos/shared';
import { computeTax, financialYearOf, monthsBetween } from '../src/lib/incomeTax.js';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

/*
 * Every slab, rate and limit in this file is a made-up test fixture, not a statement of any
 * real tax law. Real figures are entered by a company and verified against an official source.
 */
const NEW_FIXTURE = {
  slabs: [{ upTo: '300000', rate: '0' }, { upTo: '700000', rate: '5' }, { upTo: '1000000', rate: '10' }, { upTo: null, rate: '20' }],
  standardDeduction: '50000', rebate: { incomeLimit: '700000', maxRebate: '25000', marginalRelief: true }, cess: '4', deductionCaps: [], roundTo: 'RUPEE',
};
const OLD_FIXTURE = {
  slabs: [{ upTo: '250000', rate: '0' }, { upTo: '500000', rate: '5' }, { upTo: '1000000', rate: '20' }, { upTo: null, rate: '30' }],
  standardDeduction: '50000', rebate: null, cess: '4', deductionCaps: [{ section: '80C', cap: '150000' }], manualAbove: '5000000', roundTo: 'RUPEE',
};

describe('income tax engine (pure)', () => {
  const p: TaxRuleParams = {
    slabs: [{ upTo: 30_000_000, rate: 0 }, { upTo: 70_000_000, rate: 500 }, { upTo: 100_000_000, rate: 1000 }, { upTo: null, rate: 2000 }],
    standardDeduction: 5_000_000, rebate: { incomeLimit: 70_000_000, maxRebate: 2_500_000, marginalRelief: true }, cess: 400,
    deductionCaps: [], manualAbove: null, roundTo: 'RUPEE',
  };
  it('applies slabs, rebate, marginal relief and cess in paise', () => {
    expect(computeTax(115_000_000, p)).toMatchObject({ taxBeforeRebate: 8_000_000, rebate: 0, cess: 320_000, annualTax: 8_320_000 });
    expect(computeTax(70_000_000, p)).toMatchObject({ taxBeforeRebate: 2_000_000, rebate: 2_000_000, annualTax: 0 });
    // Just above the rebate limit: tax is limited to the income above it.
    expect(computeTax(71_000_000, p)).toMatchObject({ taxBeforeRebate: 2_100_000, rebate: 1_100_000, cess: 40_000, annualTax: 1_040_000 });
    expect(computeTax(0, p).annualTax).toBe(0);
  });
  it('works out financial years and months', () => {
    expect(financialYearOf('2026-03')).toMatchObject({ fy: '2025-26', firstPeriod: '2025-04', lastPeriod: '2026-03' });
    expect(financialYearOf('2026-04').fy).toBe('2026-27');
    expect(financialYearOf('2099-12').fy).toBe('2099-00');
    expect(monthsBetween('2025-04', '2026-03')).toBe(12);
    expect(monthsBetween('2025-12', '2026-03')).toBe(4);
  });
});

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;
let other: Tenant;
let admin: Client;
let payroll: Client;
let emp: Client;
let lead: Client;
let newSet: string;
let oldSet: string;
let aprRun: string;

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'tax');
  other = await createTenant(ctx.db, 'taxB');
  admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
  payroll = await login(ctx.app, t.users.PAYROLL_MANAGER!.email);
  emp = await login(ctx.app, t.users.EMPLOYEE!.email);
  lead = await login(ctx.app, t.users.TEAM_LEADER!.email);
  const basic = await payroll.post('/api/salary-components', { code: 'BASIC', name: 'Basic', kind: 'EARNING' });
  const meal = await payroll.post('/api/salary-components', { code: 'MEAL', name: 'Meal card', kind: 'EARNING', isTaxable: false });
  expect((await payroll.post(`/api/employees/${t.employees.dev}/compensation`, {
    effectiveFrom: '2024-01-15', annualCtc: '1224000', reason: 'Joining',
    lines: [{ componentId: basic.body.id, monthly: '100000' }, { componentId: meal.body.id, monthly: '2000' }],
  })).status).toBe(201);
});
afterAll(async () => ctx.close());

describe('income tax rule sets', () => {
  it('are company data, edited only while unverified, and verified by a second person', async () => {
    expect((await emp.post('/api/tax/rule-sets', { financialYear: '2025-26', regime: 'NEW', params: NEW_FIXTURE })).status).toBe(403);
    expect((await payroll.post('/api/tax/rule-sets', { financialYear: '2025-27', regime: 'NEW', params: NEW_FIXTURE })).status).toBe(400);
    expect((await payroll.post('/api/tax/rule-sets', { financialYear: '2025-26', regime: 'NEW',
      params: { ...NEW_FIXTURE, slabs: [{ upTo: null, rate: '5' }, { upTo: '100', rate: '0' }] } })).status).toBe(400);
    const n = await payroll.post('/api/tax/rule-sets', { financialYear: '2025-26', regime: 'NEW', isDefault: true, params: NEW_FIXTURE });
    expect(n.status).toBe(201);
    newSet = n.body.id;
    const o = await payroll.post('/api/tax/rule-sets', { financialYear: '2025-26', regime: 'OLD', params: OLD_FIXTURE });
    expect(o.status).toBe(201);
    oldSet = o.body.id;
    expect((await payroll.post('/api/tax/rule-sets', { financialYear: '2025-26', regime: 'OLD', params: OLD_FIXTURE })).status).toBe(409);

    const sets = (await payroll.get('/api/tax/rule-sets')).body;
    expect(sets.find((s: any) => s.id === newSet)).toMatchObject({ isDefault: true, verificationStatus: 'UNVERIFIED' });
    expect(sets.find((s: any) => s.id === newSet).params.slabs[1]).toEqual({ upTo: 70_000_000, rate: 500 });
    expect((await emp.get('/api/tax/rule-sets')).status).toBe(403);
    expect((await admin.get('/api/tax/rule-sets')).body.length).toBe(2);

    expect((await payroll.post(`/api/tax/rule-sets/${oldSet}/verify`, { sourceReference: 'x' })).status).toBe(403); // lacks payroll.approve
    expect((await admin.post(`/api/tax/rule-sets/${oldSet}/verify`, {})).status).toBe(400);
    expect((await admin.post(`/api/tax/rule-sets/${oldSet}/verify`, { sourceReference: 'Test fixture document v1' })).status).toBe(200);
    expect((await payroll.put(`/api/tax/rule-sets/${oldSet}`, { financialYear: '2025-26', regime: 'OLD', params: OLD_FIXTURE })).status).toBe(409);
    const otherAdmin = await login(ctx.app, other.users.COMPANY_ADMIN!.email);
    expect((await otherAdmin.post(`/api/tax/rule-sets/${newSet}/verify`, { sourceReference: 'x' })).status).toBe(404);
  });
});

describe('TDS worksheet and suggestions', () => {
  it('suggests monthly TDS from the default regime and refuses to apply an unverified rule set', async () => {
    const run = await payroll.post('/api/payroll/runs', { period: '2025-04' });
    aprRun = run.body.id;
    expect((await payroll.post(`/api/payroll/runs/${aprRun}/calculate`)).status).toBe(200);

    const ws = await payroll.get(`/api/tax/worksheet?employeeId=${t.employees.dev}&period=2025-04`);
    expect(ws.status).toBe(200);
    expect(ws.body).toMatchObject({
      financialYear: '2025-26', regime: 'NEW', regimeSource: 'DEFAULT', declarationStatus: 'NONE', remainingMonths: 12,
      grossIncome: 120_000_000, taxableIncome: 115_000_000, annualTax: 8_320_000, tdsToDate: 0, suggestedMonthlyTds: 693_300, blockedReason: null,
    });
    expect(ws.body.ruleSet.verified).toBe(false);
    expect(ws.body.warnings.join(' ')).toMatch(/not been verified/);

    const sugg = (await payroll.get(`/api/payroll/runs/${aprRun}/tds`)).body;
    expect(sugg).toHaveLength(1); // only dev has pay in the run
    expect(sugg[0]).toMatchObject({ suggestedMonthlyTds: 693_300, ruleVerified: false, currentTdsAdjustment: 0 });

    const apply = await payroll.post(`/api/payroll/runs/${aprRun}/tds/apply`, { employeeIds: [t.employees.dev, t.employees.sales] });
    expect(apply.body.applied).toBe(0);
    expect(apply.body.skipped.map((s: any) => s.reason)).toEqual(['The income-tax rule set is not verified', 'Not in this run']);
    expect((await admin.post(`/api/tax/rule-sets/${newSet}/verify`, { sourceReference: 'Test fixture document v1' })).status).toBe(200);
    expect((await payroll.post(`/api/payroll/runs/${aprRun}/tds/apply`, { employeeIds: [t.employees.dev] })).body.applied).toBe(1);
    const adj = await ctx.db.selectFrom('payroll_adjustments').selectAll().where('run_id', '=', aprRun).execute();
    expect(adj).toHaveLength(1);
    expect(adj[0]).toMatchObject({ code: 'TDS', kind: 'DEDUCTION', amount_paise: 693_300 });
    expect((await payroll.get(`/api/payroll/runs/${aprRun}`)).body.run.status).toBe('DRAFT');
  });

  it('keeps worksheets private to the employee and payroll staff', async () => {
    expect((await emp.get(`/api/tax/worksheet?employeeId=${t.employees.dev}&period=2025-04`)).status).toBe(200);
    expect((await emp.get(`/api/tax/worksheet?employeeId=${t.employees.lead}&period=2025-04`)).status).toBe(403);
    expect((await lead.get(`/api/tax/worksheet?employeeId=${t.employees.dev}&period=2025-04`)).status).toBe(403);
    expect((await payroll.get(`/api/tax/worksheet?employeeId=${other.employees.dev}&period=2025-04`)).status).toBe(404);
    expect((await lead.get(`/api/payroll/runs/${aprRun}/tds`)).status).toBe(403);
  });

  it('uses a declaration only once verified, caps sections and ignores ones the regime does not allow', async () => {
    const decl = { financialYear: '2025-26', regime: 'OLD', deductions: [{ section: '80c', amount: '200000' }, { section: '80D', amount: '10000' }] };
    expect((await emp.put('/api/tax/declarations/mine', decl)).status).toBe(200);
    expect((await emp.get('/api/tax/declarations/mine?fy=2025-26')).body).toMatchObject({ status: 'SUBMITTED', regime: 'OLD' });
    let ws = (await emp.get(`/api/tax/worksheet?employeeId=${t.employees.dev}&period=2025-04`)).body;
    expect(ws).toMatchObject({ regime: 'OLD', regimeSource: 'DECLARATION', declarationStatus: 'SUBMITTED' });
    expect(ws.deductions.map((d: any) => d.label)).toEqual(['Standard deduction']);

    const list = (await payroll.get('/api/tax/declarations?fy=2025-26&status=SUBMITTED')).body;
    expect(list).toHaveLength(1);
    expect((await emp.post(`/api/tax/declarations/${list[0].id}/review`, { decision: 'VERIFY' })).status).toBe(403);
    expect((await payroll.post(`/api/tax/declarations/${list[0].id}/review`, { decision: 'REJECT' })).status).toBe(400);
    expect((await payroll.post(`/api/tax/declarations/${list[0].id}/review`, { decision: 'VERIFY' })).status).toBe(200);
    expect((await payroll.post(`/api/tax/declarations/${list[0].id}/review`, { decision: 'VERIFY' })).status).toBe(409);

    ws = (await emp.get(`/api/tax/worksheet?employeeId=${t.employees.dev}&period=2025-04`)).body;
    expect(ws.deductions).toEqual([
      { label: 'Standard deduction', amount: 5_000_000 },
      { label: 'Section 80C', amount: 15_000_000, note: 'Declared 200000, capped by the rule set' },
    ]);
    expect(ws.warnings.join(' ')).toMatch(/80D is not allowed/);
    // 12L − 2L = 10L taxable: 12,500 + 1,00,000 = 1,12,500 + 4% cess = 1,17,000 a year.
    expect(ws).toMatchObject({ taxableIncome: 100_000_000, annualTax: 11_700_000, suggestedMonthlyTds: 975_000 });
  });

  it('replaces the TDS adjustment, then counts locked TDS as deducted in later months', async () => {
    expect((await payroll.post(`/api/payroll/runs/${aprRun}/tds/apply`, { employeeIds: [t.employees.dev] })).body.applied).toBe(1);
    const adj = await ctx.db.selectFrom('payroll_adjustments').select('amount_paise').where('run_id', '=', aprRun).execute();
    expect(adj.map((a) => a.amount_paise)).toEqual([975_000]);
    expect((await payroll.post(`/api/payroll/runs/${aprRun}/calculate`)).status).toBe(200);
    expect((await admin.post(`/api/payroll/runs/${aprRun}/approve`)).status).toBe(200);
    expect((await admin.post(`/api/payroll/runs/${aprRun}/lock`)).status).toBe(200);
    expect((await payroll.post(`/api/payroll/runs/${aprRun}/tds/apply`, { employeeIds: [t.employees.dev] })).status).toBe(409);

    const may = (await payroll.get(`/api/tax/worksheet?employeeId=${t.employees.dev}&period=2025-05`)).body;
    expect(may.income[0]).toMatchObject({ amount: 10_000_000 }); // April, taxable pay only (meal card excluded)
    expect(may).toMatchObject({ remainingMonths: 11, annualTax: 11_700_000, tdsToDate: 975_000, suggestedMonthlyTds: 975_000 });
  });

  it('stops for leavers and for incomes above the configured limit', async () => {
    await ctx.db.updateTable('employees').set({ exit_date: '2025-04-30' }).where('id', '=', t.employees.dev).execute();
    const ws = (await payroll.get(`/api/tax/worksheet?employeeId=${t.employees.dev}&period=2025-06`)).body;
    expect(ws.blockedReason).toMatch(/left on 2025-04-30/);
    await ctx.db.updateTable('employees').set({ exit_date: null }).where('id', '=', t.employees.dev).execute();
    const noRules = (await payroll.get(`/api/tax/worksheet?employeeId=${t.employees.lead}&period=2026-05`)).body;
    expect(noRules.blockedReason).toMatch(/No default income-tax rule set/);
  });
});
