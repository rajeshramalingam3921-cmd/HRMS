import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { applyBp, calculateEmployee, csvField, mulDiv, roundPaise } from '../src/lib/payroll.js';
import { formatPaise, paiseToDecimal, parsePaise } from '@peopleos/shared';
import { createTenant, login, setupApp, type Client, type Tenant } from './helpers.js';

describe('money and calculation engine (pure)', () => {
  it('parses and formats money without floating point', () => {
    expect(parsePaise('1234.5')).toBe(123450);
    expect(parsePaise('0.07')).toBe(7);
    expect(parsePaise('1,00,000')).toBe(10_000_000);
    expect(parsePaise('12.345')).toBeNull();
    expect(parsePaise('-5')).toBeNull();
    expect(paiseToDecimal(123405)).toBe('1234.05');
    expect(formatPaise(1_234_567_89)).toBe('₹12,34,567.89');
  });

  it('rounds half up with exact integer arithmetic', () => {
    expect(mulDiv(3_000_000, 29, 31)).toBe(2_806_452); // 2806451.61…
    expect(mulDiv(5, 1, 2)).toBe(3);
    expect(mulDiv(1, 1, 3)).toBe(0);
    expect(roundPaise(180_050, 'RUPEE')).toBe(180_100);
    expect(roundPaise(180_049, 'RUPEE')).toBe(180_000);
    expect(applyBp(1_500_000, 1200, 'RUPEE')).toBe(180_000);
    expect(() => mulDiv(1.5, 1, 1)).toThrow();
  });

  it('prorates by payable days, caps PF wages, checks ESI eligibility and picks the PT slab', () => {
    const r = calculateEmployee({
      daysInPeriod: 30, employedDays: 30, lopDays: 1.5,
      components: [
        { code: 'BASIC', name: 'Basic', kind: 'EARNING', monthly: 1_200_000, isPfWage: true, prorate: true },
        { code: 'HRA', name: 'HRA', kind: 'EARNING', monthly: 600_000, isPfWage: false, prorate: true },
        { code: 'CONV', name: 'Conveyance', kind: 'EARNING', monthly: 160_000, isPfWage: false, prorate: false },
      ],
      adjustments: [{ code: 'TDS', label: 'Income tax', kind: 'DEDUCTION', amount: 50_000 }],
      pf: { id: 'pf', verified: false, employeeRate: 1200, employerRate: 1200, wageCeiling: 1_500_000, roundTo: 'RUPEE' },
      esi: { id: 'esi', verified: false, employeeRate: 75, employerRate: 325, grossCeiling: 2_100_000, roundTo: 'PAISE' },
      pt: { id: 'pt', verified: false, jurisdiction: 'KA', slabs: [{ upTo: null, amount: 20_000 }, { upTo: 1_000_000, amount: 0 }], roundTo: 'RUPEE' },
    });
    expect(r.payableDays).toBe(28.5);
    const amt = (code: string) => r.lines.find((l) => l.code === code)?.amount;
    expect(amt('BASIC')).toBe(1_140_000); // 12000 × 28.5 / 30
    expect(amt('HRA')).toBe(570_000);
    expect(amt('CONV')).toBe(160_000); // not prorated
    expect(r.gross).toBe(1_870_000);
    expect(amt('PF_EE')).toBe(136_800); // 12% of 11400 (under the cap), rounded to the rupee
    expect(amt('ESI_EE')).toBe(14_025); // eligible: full gross 19600 ≤ 21000; 0.75% of 18700
    expect(amt('ESI_ER')).toBe(60_775);
    expect(amt('PT')).toBe(20_000);
    expect(r.deductions).toBe(136_800 + 14_025 + 20_000 + 50_000);
    expect(r.net).toBe(r.gross - r.deductions);
    expect(r.employer).toBe(136_800 + 60_775);
    expect(r.rulesUsed.every((x) => !x.verified)).toBe(true);
  });

  it('neutralises spreadsheet formulas in CSV output', () => {
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField('+91')).toBe(`'+91`);
    expect(csvField(-5)).toBe('-5');
    expect(csvField('a,b')).toBe('"a,b"');
  });
});

let ctx: Awaited<ReturnType<typeof setupApp>>;
let t: Tenant;
let other: Tenant;
let admin: Client;
let payroll: Client;
let hrExec: Client;
let auditor: Client;
let emp: Client;
let lead: Client;
const comp: Record<string, string> = {};
let runId: string;

beforeAll(async () => {
  ctx = await setupApp();
  t = await createTenant(ctx.db, 'pay');
  other = await createTenant(ctx.db, 'payB');
  await ctx.db.updateTable('branches').set({ state: 'Karnataka' }).where('id', '=', t.branch).execute();
  admin = await login(ctx.app, t.users.COMPANY_ADMIN!.email);
  payroll = await login(ctx.app, t.users.PAYROLL_MANAGER!.email);
  hrExec = await login(ctx.app, t.users.HR_EXECUTIVE!.email);
  auditor = await login(ctx.app, t.users.AUDITOR!.email);
  emp = await login(ctx.app, t.users.EMPLOYEE!.email);
  lead = await login(ctx.app, t.users.TEAM_LEADER!.email);
});
afterAll(async () => ctx.close());

describe('compensation', () => {
  it('only compensation managers define components', async () => {
    expect((await hrExec.post('/api/salary-components', { code: 'BASIC', name: 'Basic', kind: 'EARNING' })).status).toBe(403);
    for (const [code, name, isPfWage] of [['BASIC', 'Basic salary', true], ['HRA', 'House rent allowance', false], ['SPECIAL', 'Special allowance', false]] as const) {
      const r = await payroll.post('/api/salary-components', { code, name, kind: 'EARNING', isPfWage });
      expect(r.status).toBe(201);
      comp[code] = r.body.id;
    }
    expect((await payroll.post('/api/salary-components', { code: 'X', name: 'X', kind: 'DEDUCTION', isPfWage: true })).status).toBe(400);
  });

  it('records effective-dated revisions; history is append-only', async () => {
    const body = {
      effectiveFrom: '2024-01-15', annualCtc: '600000', reason: 'Joining offer',
      lines: [{ componentId: comp.BASIC, monthly: '30000' }, { componentId: comp.HRA, monthly: '12000.00' }, { componentId: comp.SPECIAL, monthly: 8000 }],
    };
    expect((await payroll.post(`/api/employees/${t.employees.dev}/compensation`, body)).status).toBe(201);
    expect((await payroll.post(`/api/employees/${t.employees.lead}/compensation`, { ...body, lines: [{ componentId: comp.BASIC, monthly: '40000' }] })).status).toBe(201);
    expect((await payroll.post(`/api/employees/${t.employees.dev}/compensation`, { ...body, effectiveFrom: '2020-01-01' })).status).toBe(400);
    expect((await payroll.post(`/api/employees/${t.employees.dev}/compensation`, { ...body, lines: [{ componentId: comp.BASIC, monthly: '1.234' }] })).status).toBe(400);
    await expect(sql`UPDATE compensation_lines SET monthly_paise = 1`.execute(ctx.db)).rejects.toThrow(/append-only/);
  });

  it('enforces field-level access to pay data', async () => {
    const own = await emp.get(`/api/employees/${t.employees.dev}/compensation`);
    expect(own.status).toBe(200);
    expect(own.body.current.lines.find((l: any) => l.code === 'BASIC').monthly).toBe(3_000_000);
    expect(own.body.canManage).toBe(false);
    expect((await emp.get(`/api/employees/${t.employees.lead}/compensation`)).status).toBe(403);
    expect((await lead.get(`/api/employees/${t.employees.dev}/compensation`)).status).toBe(403); // managers do not see pay
    expect((await hrExec.get(`/api/employees/${t.employees.dev}/compensation`)).status).toBe(403);
    expect((await auditor.get(`/api/employees/${t.employees.dev}/compensation`)).status).toBe(403);
    expect((await payroll.get(`/api/employees/${other.employees.dev}/compensation`)).status).toBe(404);
    // Employee records never carry salary fields.
    expect(JSON.stringify((await admin.get(`/api/employees/${t.employees.dev}`)).body)).not.toMatch(/ctc|salary|paise/i);
  });

  it('stores bank details encrypted and only shows the last four digits', async () => {
    const r = await ctx.app.inject({ method: 'PUT', url: `/api/employees/${t.employees.dev}/payment-details`,
      payload: { accountHolder: 'Dev Test', accountNumber: '001234567890', ifsc: 'abcd0123456', bankName: 'Test Bank' },
      headers: { cookie: payroll.cookie, 'x-csrf-token': payroll.csrf } });
    expect(r.statusCode).toBe(200);
    const row = await ctx.db.selectFrom('employee_payment_details').selectAll().where('employee_id', '=', t.employees.dev).executeTakeFirstOrThrow();
    expect(row.account_number_enc).not.toContain('001234567890');
    expect((await emp.get(`/api/employees/${t.employees.dev}/compensation`)).body.paymentDetails.accountMasked).toBe('•••• 7890');
  });
});

describe('statutory rules', () => {
  it('are data with verification by a second person', async () => {
    const pf = await payroll.post('/api/statutory-rules', { kind: 'PF', jurisdiction: 'IN', effectiveFrom: '2024-01-01',
      params: { employeeRate: '12', employerRate: '12', wageCeiling: '15000', roundTo: 'RUPEE' } });
    expect(pf.status).toBe(201);
    await payroll.post('/api/statutory-rules', { kind: 'ESI', jurisdiction: 'IN', effectiveFrom: '2024-01-01',
      params: { employeeRate: '0.75', employerRate: '3.25', grossCeiling: '21000', roundTo: 'PAISE' } });
    const pt = await payroll.post('/api/statutory-rules', { kind: 'PT', jurisdiction: 'Karnataka', effectiveFrom: '2024-01-01',
      params: { slabs: [{ upTo: '24999', amount: '0' }, { upTo: null, amount: '200' }] } });
    expect(pt.status).toBe(201);
    // Overlapping rule for the same kind and jurisdiction is refused by the database.
    expect((await payroll.post('/api/statutory-rules', { kind: 'PF', jurisdiction: 'in', effectiveFrom: '2025-01-01',
      params: { employeeRate: '10', employerRate: '10', roundTo: 'RUPEE' } })).status).toBe(409);
    expect((await payroll.post(`/api/statutory-rules/${pf.body.id}/verify`, { sourceReference: 'x' })).status).toBe(403); // lacks payroll.approve
    expect((await admin.post(`/api/statutory-rules/${pf.body.id}/verify`, {})).status).toBe(400);
    const rules = (await payroll.get('/api/statutory-rules')).body;
    expect(rules.every((r: any) => r.verificationStatus === 'UNVERIFIED')).toBe(true);
    expect(rules.find((r: any) => r.kind === 'PF').params).toMatchObject({ employeeRate: 1200, wageCeiling: 1_500_000 });
  });
});

describe('payroll run', () => {
  it('calculates with loss of pay, statutory rules and adjustments, with a traceable ledger', async () => {
    const types = await ctx.db.insertInto('leave_types').values({ company_id: t.companyId, code: 'LWP', name: 'Unpaid', is_paid: false, annual_entitlement: 0, accrual: 'NONE', carry_forward_max: 0, allow_negative: true })
      .returning('id').executeTakeFirstOrThrow();
    await ctx.db.insertInto('leave_requests').values({ company_id: t.companyId, employee_id: t.employees.dev, leave_type_id: types.id,
      start_date: '2025-03-10', end_date: '2025-03-11', days: 2, status: 'APPROVED' }).execute();

    expect((await hrExec.post('/api/payroll/runs', { period: '2025-03' })).status).toBe(403);
    const run = await payroll.post('/api/payroll/runs', { period: '2025-03' });
    expect(run.status).toBe(201);
    runId = run.body.id;
    expect((await payroll.post('/api/payroll/runs', { period: '2025-03' })).status).toBe(409);
    expect((await payroll.post(`/api/payroll/runs/${runId}/adjustments`, { employeeId: t.employees.dev, kind: 'DEDUCTION', code: 'TDS', label: 'Income tax (TDS)', amount: '2500' })).status).toBe(201);
    expect((await payroll.post(`/api/payroll/runs/${runId}/adjustments`, { employeeId: t.employees.dev, kind: 'EARNING', code: 'BONUS', label: 'Spot bonus', amount: '1000.50' })).status).toBe(201);
    expect((await payroll.post(`/api/payroll/runs/${runId}/adjustments`, { employeeId: t.users.PAYROLL_MANAGER!.employeeId ?? other.employees.dev, kind: 'EARNING', code: 'X', label: 'x', amount: '1' })).status).toBe(404);

    const calc = await payroll.post(`/api/payroll/runs/${runId}/calculate`);
    expect(calc.status).toBe(200);
    expect(calc.body).toMatchObject({ employees: 2, skipped: 2 }); // manager and sales have no compensation

    const detail = (await payroll.get(`/api/payroll/runs/${runId}`)).body;
    expect(detail.run.status).toBe('CALCULATED');
    expect(detail.run.usesUnverifiedRules).toBe(true);
    const dev = detail.employees.find((e: any) => e.employee.id === t.employees.dev);
    expect(dev).toMatchObject({ daysInPeriod: 31, lopDays: 2, payableDays: 29 });
    const basic = mulDiv(3_000_000, 29, 31);
    const hra = mulDiv(1_200_000, 29, 31);
    const special = mulDiv(800_000, 29, 31);
    const gross = basic + hra + special + 100_050;
    expect(dev.gross).toBe(gross);
    // PF on capped wages 15000 → 1800; ESI not applicable (gross above ceiling); PT slab 200; TDS 2500.
    expect(dev.deductions).toBe(180_000 + 20_000 + 250_000);
    expect(dev.net).toBe(gross - 450_000);
    expect(dev.employer).toBe(180_000);

    const lines = (await payroll.get(`/api/payroll/runs/${runId}/employees/${dev.id}/lines`)).body;
    expect(lines.map((l: any) => l.code)).toEqual(['BASIC', 'HRA', 'SPECIAL', 'BONUS', 'PF_EE', 'PF_ER', 'PT', 'TDS']);
    expect(lines[0].basis).toMatchObject({ monthly: 3_000_000, payableDays: 29, daysInPeriod: 31 });
    expect(lines.find((l: any) => l.code === 'PF_EE').basis).toMatchObject({ base: 1_500_000, rateBp: 1200, verified: false });
    expect(detail.run.gross).toBe(detail.employees.reduce((s: number, e: any) => s + e.gross, 0));
  });

  it('separates calculation from approval and blocks unverified rules outside demo companies', async () => {
    expect((await payroll.post(`/api/payroll/runs/${runId}/approve`)).status).toBe(403);
    const blocked = await admin.post(`/api/payroll/runs/${runId}/approve`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/not been verified/);

    for (const r of (await admin.get('/api/statutory-rules')).body) {
      expect((await admin.post(`/api/statutory-rules/${r.id}/verify`, { sourceReference: 'Checked against the official notification (test)' })).status).toBe(200);
    }
    // Rules changed, so recalculate before approval; the calculator still cannot approve their own run.
    expect((await admin.post(`/api/payroll/runs/${runId}/calculate`)).status).toBe(200);
    expect((await admin.post(`/api/payroll/runs/${runId}/approve`)).status).toBe(403);
    expect((await payroll.post(`/api/payroll/runs/${runId}/calculate`)).status).toBe(200);
    expect((await admin.post(`/api/payroll/runs/${runId}/approve`)).status).toBe(200);
  });

  it('never changes an approved or locked payroll', async () => {
    expect((await payroll.post(`/api/payroll/runs/${runId}/calculate`)).status).toBe(409);
    expect((await payroll.post(`/api/payroll/runs/${runId}/adjustments`, { employeeId: t.employees.dev, kind: 'EARNING', code: 'X', label: 'x', amount: '1' })).status).toBe(409);
    await expect(sql`UPDATE payroll_lines SET amount_paise = 1 WHERE run_id = ${runId}`.execute(ctx.db)).rejects.toThrow(/cannot be changed/);
    await expect(sql`UPDATE payroll_runs SET net_paise = 1 WHERE id = ${runId}`.execute(ctx.db)).rejects.toThrow(/cannot be changed/);
    // Back-dated compensation changes over an approved period are refused.
    expect((await payroll.post(`/api/employees/${t.employees.dev}/compensation`, { effectiveFrom: '2025-02-01', annualCtc: '1', reason: 'x', lines: [{ componentId: comp.BASIC, monthly: '1' }] })).status).toBe(409);

    // Payslips are not visible until the run is locked.
    expect((await emp.get('/api/payslips')).body).toEqual([]);
    expect((await admin.post(`/api/payroll/runs/${runId}/lock`)).status).toBe(200);
    await expect(sql`UPDATE payroll_runs SET status = 'DRAFT' WHERE id = ${runId}`.execute(ctx.db)).rejects.toThrow(/locked/);
    await expect(sql`DELETE FROM payroll_runs WHERE id = ${runId}`.execute(ctx.db)).rejects.toThrow(/never deleted/);
    expect((await admin.post(`/api/payroll/runs/${runId}/reopen`, { reason: 'try' })).status).toBe(409);
  });

  it('gives employees their own payslips only', async () => {
    const list = (await emp.get('/api/payslips')).body;
    expect(list).toHaveLength(1);
    const slip = await emp.get(`/api/payslips/${list[0].id}`);
    expect(slip.status).toBe(200);
    expect(slip.body).toMatchObject({ period: '2025-03', payableDays: 29, lopDays: 2, bankAccountMasked: '•••• 7890' });
    expect(slip.body.lines.length).toBeGreaterThan(5);
    expect((await lead.get(`/api/payslips/${list[0].id}`)).status).toBe(404);
    const otherAdmin = await login(ctx.app, other.users.COMPANY_ADMIN!.email);
    expect((await otherAdmin.get(`/api/payslips/${list[0].id}`)).status).toBe(404);
    expect((await otherAdmin.get(`/api/payroll/runs/${runId}`)).status).toBe(404);
  });

  it('exports respect permissions; bank file is approver-only and audited', async () => {
    const reg = await ctx.app.inject({ method: 'GET', url: `/api/payroll/runs/${runId}/register.csv`, headers: { cookie: auditor.cookie } });
    expect(reg.statusCode).toBe(200);
    expect(reg.headers['content-type']).toMatch(/text\/csv/);
    expect(reg.body).toContain('BASIC');
    expect(reg.body).not.toContain('001234567890');
    const empReg = await ctx.app.inject({ method: 'GET', url: `/api/payroll/runs/${runId}/register.csv`, headers: { cookie: emp.cookie } });
    expect(empReg.statusCode).toBe(403);
    const bankAud = await ctx.app.inject({ method: 'GET', url: `/api/payroll/runs/${runId}/bank.csv`, headers: { cookie: auditor.cookie } });
    expect(bankAud.statusCode).toBe(403);
    const bankPay = await ctx.app.inject({ method: 'GET', url: `/api/payroll/runs/${runId}/bank.csv`, headers: { cookie: payroll.cookie } });
    expect(bankPay.statusCode).toBe(403);
    const bank = await ctx.app.inject({ method: 'GET', url: `/api/payroll/runs/${runId}/bank.csv`, headers: { cookie: admin.cookie } });
    expect(bank.statusCode).toBe(200);
    expect(bank.body).toContain('001234567890');
    expect(bank.body).toContain('MISSING BANK DETAILS'); // the lead has no bank details
    const audit = await ctx.db.selectFrom('audit_logs').select(['action', 'metadata']).where('company_id', '=', t.companyId).where('action', 'like', 'payroll.%').execute();
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['payroll.calculated', 'payroll.approved', 'payroll.locked', 'payroll.bank_file_exported']));
    expect(JSON.stringify(audit)).not.toContain('001234567890');
  });

  it('attendance-based loss of pay counts unrecorded working days', async () => {
    const r = await payroll.post('/api/payroll/runs', { period: '2025-04', lopSource: 'ATTENDANCE' });
    expect((await payroll.post(`/api/payroll/runs/${r.body.id}/calculate`)).status).toBe(200);
    const dev = (await payroll.get(`/api/payroll/runs/${r.body.id}`)).body.employees.find((e: any) => e.employee.id === t.employees.dev);
    expect(dev.lopDays).toBe(22); // no attendance recorded on any of April 2025's 22 weekdays
    expect(dev.payableDays).toBe(8);
    expect((await payroll.post(`/api/payroll/runs/${r.body.id}/cancel`)).status).toBe(200);
    expect((await payroll.post('/api/payroll/runs', { period: '2025-04' })).status).toBe(201);
  });
});
