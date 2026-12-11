/**
 * Adds sample leave, attendance (and later module) data to the DEMO company only.
 * Idempotent: each block is skipped when the demo company already has that kind of data,
 * so it can be re-run after new modules ship without touching anything else.
 * Never runs against a company that is not flagged is_demo.
 */
import type { DB } from './index.js';
import { computeMetrics, ruleOf } from '../lib/attendance.js';
import { addDays, localParts, weekday, zonedToUtc } from '../lib/calendar.js';
import { runAllocations } from '../lib/leave.js';

export async function seedDemoModules(db: DB, encrypt: (plain: string) => string) {
  const company = await db.selectFrom('companies').select(['id', 'timezone', 'is_demo']).where('code', '=', 'DEMO').executeTakeFirst();
  if (!company?.is_demo) throw new Error('Demo company not found (or not flagged as demo). Nothing was changed.');
  const cid = company.id;
  const tz = company.timezone;
  const today = localParts(tz).date;
  const year = Number(today.slice(0, 4));
  const done: string[] = [];

  // ---- Leave types (sample policy values for the demo company only)
  if (!(await db.selectFrom('leave_types').select('id').where('company_id', '=', cid).executeTakeFirst())) {
    await db.insertInto('leave_types').values([
      { company_id: cid, code: 'CL', name: 'Casual Leave', is_paid: true, annual_entitlement: 12, accrual: 'ANNUAL', carry_forward_max: 0, allow_half_day: true, allow_negative: false },
      { company_id: cid, code: 'SL', name: 'Sick Leave', is_paid: true, annual_entitlement: 12, accrual: 'ANNUAL', carry_forward_max: 0, allow_half_day: true, allow_negative: false },
      { company_id: cid, code: 'EL', name: 'Earned Leave', is_paid: true, annual_entitlement: 15, accrual: 'MONTHLY', carry_forward_max: 30, allow_half_day: false, allow_negative: false },
      { company_id: cid, code: 'LOP', name: 'Leave Without Pay', is_paid: false, annual_entitlement: 0, accrual: 'NONE', carry_forward_max: 0, allow_half_day: true, allow_negative: true },
    ]).execute();
    done.push('leave types');
  }

  // ---- Holidays: fixed-date national holidays only (movable festivals vary by year and state)
  if (!(await db.selectFrom('holidays').select('id').where('company_id', '=', cid).where('date', '>=', `${year}-01-01`).executeTakeFirst())) {
    await db.insertInto('holidays').values([
      { company_id: cid, date: `${year}-01-26`, name: 'Republic Day' },
      { company_id: cid, date: `${year}-05-01`, name: 'Labour Day', is_optional: true },
      { company_id: cid, date: `${year}-08-15`, name: 'Independence Day' },
      { company_id: cid, date: `${year}-10-02`, name: 'Gandhi Jayanti' },
      { company_id: cid, date: `${year}-12-25`, name: 'Christmas' },
    ]).execute();
    done.push('holidays');
  }

  // ---- Default shift
  let shift = await db.selectFrom('shifts').selectAll().where('company_id', '=', cid).where('is_default', '=', true).executeTakeFirst();
  if (!shift) {
    shift = await db.insertInto('shifts').values({ company_id: cid, name: 'General', start_time: '09:30', end_time: '18:30', grace_minutes: 15, half_day_minutes: 240, full_day_minutes: 480, is_default: true })
      .returningAll().executeTakeFirstOrThrow();
    done.push('shift');
  }

  // ---- Entitlements for the current year
  const alloc = await runAllocations(db, cid, year, today, null);
  if (alloc.entriesCreated) done.push(`${alloc.entriesCreated} leave credits`);

  const emps = await db.selectFrom('employees as e').leftJoin('users as u', 'u.id', 'e.user_id')
    .select(['e.id', 'e.manager_id', 'e.date_of_joining', 'u.email'])
    .where('e.company_id', '=', cid).where('e.status', 'in', ['ACTIVE', 'PROBATION', 'NOTICE_PERIOD']).orderBy('e.employee_code').execute();
  const types = Object.fromEntries((await db.selectFrom('leave_types').select(['id', 'code']).where('company_id', '=', cid).execute()).map((t) => [t.code, t.id]));

  // ---- Sample leave requests (pending ones give managers something to approve)
  if (!(await db.selectFrom('leave_requests').select('id').where('company_id', '=', cid).executeTakeFirst())) {
    const nextWorkday = (from: string) => { let d = from; while ([0, 6].includes(weekday(d))) d = addDays(d, 1); return d; };
    const reports = emps.filter((e) => e.manager_id && e.email !== 'employee@demo.peopleos.local').slice(0, 4);
    for (const [i, e] of reports.entries()) {
      const d = nextWorkday(addDays(today, 7 + i * 3));
      if (d.slice(0, 4) !== today.slice(0, 4)) continue;
      await db.insertInto('leave_requests').values({
        company_id: cid, employee_id: e.id, leave_type_id: types.CL!, start_date: d, end_date: d, days: 1, reason: 'Personal work (sample)',
      }).execute();
    }
    done.push('sample leave requests');
  }

  // ---- Sample attendance: the last 10 weekdays for employees with sign-ins, plus a spread of others
  if (!(await db.selectFrom('attendance_records').select('id').where('company_id', '=', cid).executeTakeFirst())) {
    const rule = ruleOf(shift);
    const sample = emps.filter((_, i) => i % 2 === 0 || _.email);
    let d = addDays(today, -1);
    let n = 0;
    const rows = [];
    while (n < 10) {
      if (![0, 6].includes(weekday(d))) {
        n++;
        for (const [i, e] of sample.entries()) {
          if (e.date_of_joining > d || (i + n) % 13 === 0) continue; // a few absences
          const inMin = 9 * 60 + 15 + ((i * 7 + n * 5) % 35);
          const outMin = inMin + 8 * 60 + 15 + ((i * 3 + n) % 50);
          const hh = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
          const ci = zonedToUtc(tz, d, hh(inMin));
          const co = zonedToUtc(tz, d, hh(outMin));
          const m = computeMetrics(tz, rule, ci, co);
          rows.push({ company_id: cid, employee_id: e.id, date: d, check_in: ci, check_out: co, source: 'MANUAL' as const, status: m.status,
            worked_minutes: m.worked, late_minutes: m.late, early_leave_minutes: m.early, overtime_minutes: m.overtime });
        }
      }
      d = addDays(d, -1);
    }
    if (rows.length) await db.insertInto('attendance_records').values(rows).execute();
    done.push(`${rows.length} sample attendance records`);
  }
  // ---- Payroll: components, sample compensation, bank details and UNVERIFIED sample statutory rules
  if (!(await db.selectFrom('salary_components').select('id').where('company_id', '=', cid).executeTakeFirst())) {
    const comps = await db.insertInto('salary_components').values([
      { company_id: cid, code: 'BASIC', name: 'Basic salary', kind: 'EARNING', is_pf_wage: true, sort_order: 10 },
      { company_id: cid, code: 'HRA', name: 'House rent allowance', kind: 'EARNING', sort_order: 20 },
      { company_id: cid, code: 'SPECIAL', name: 'Special allowance', kind: 'EARNING', sort_order: 30 },
    ]).returning(['id', 'code']).execute();
    const id = (c: string) => comps.find((x) => x.code === c)!.id;
    const payEmps = await db.selectFrom('employees').select(['id', 'date_of_joining', 'employee_code'])
      .where('company_id', '=', cid).where('status', '<>', 'EXITED').orderBy('employee_code').execute();
    for (const [i, e] of payEmps.entries()) {
      const monthlyRupees = 18_000 + ((i * 7919) % 160) * 1_000; // ₹18,000 – ₹1,77,000 a month (sample)
      const basic = Math.round(monthlyRupees * 0.5);
      const hra = Math.round(monthlyRupees * 0.2);
      const special = monthlyRupees - basic - hra;
      const rev = await db.insertInto('compensation_revisions').values({
        company_id: cid, employee_id: e.id, effective_from: e.date_of_joining, annual_ctc_paise: monthlyRupees * 12 * 100, reason: 'Sample structure (demo data)',
      }).returning('id').executeTakeFirstOrThrow();
      await db.insertInto('compensation_lines').values([
        { company_id: cid, revision_id: rev.id, component_id: id('BASIC'), monthly_paise: basic * 100 },
        { company_id: cid, revision_id: rev.id, component_id: id('HRA'), monthly_paise: hra * 100 },
        { company_id: cid, revision_id: rev.id, component_id: id('SPECIAL'), monthly_paise: special * 100 },
      ]).execute();
      if (i % 5 !== 4) { // a few left without bank details so the bank file shows what is missing
        const acct = `90000000${String(i).padStart(4, '0')}`;
        await db.insertInto('employee_payment_details').values({
          employee_id: e.id, company_id: cid, account_holder: 'Sample account holder', account_number_enc: encrypt(acct), account_last4: acct.slice(-4),
          ifsc: 'DEMO0000001', bank_name: 'Sample Bank (demo)',
        }).execute();
      }
    }
    const note = 'Illustrative sample values for the demo company. NOT verified — check against the official notification before any real use.';
    await db.insertInto('statutory_rules').values([
      { company_id: cid, kind: 'PF', jurisdiction: 'IN', effective_from: '2020-01-01', notes: note,
        params: JSON.stringify({ employeeRate: 1200, employerRate: 1200, wageCeiling: 1_500_000, roundTo: 'RUPEE' }) },
      { company_id: cid, kind: 'ESI', jurisdiction: 'IN', effective_from: '2020-01-01', notes: note,
        params: JSON.stringify({ employeeRate: 75, employerRate: 325, grossCeiling: 2_100_000, roundTo: 'PAISE' }) },
      { company_id: cid, kind: 'PT', jurisdiction: 'Karnataka', effective_from: '2020-01-01', notes: note,
        params: JSON.stringify({ slabs: [{ upTo: 2_499_900, amount: 0 }, { upTo: null, amount: 20_000 }], roundTo: 'RUPEE' }) },
    ]).execute();
    done.push(`payroll setup and sample compensation for ${payEmps.length} employees`);
  }
  return done;
}
