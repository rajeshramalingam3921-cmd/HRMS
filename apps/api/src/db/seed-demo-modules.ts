/**
 * Adds sample leave, attendance (and later module) data to the DEMO company only.
 * Idempotent: each block is skipped when the demo company already has that kind of data,
 * so it can be re-run after new modules ship without touching anything else.
 * Never runs against a company that is not flagged is_demo.
 */
import { startChecklist } from '../lib/lifecycle.js';
import type { DB } from './index.js';
import { computeMetrics, ruleOf } from '../lib/attendance.js';
import { addDays, localParts, weekday, zonedToUtc } from '../lib/calendar.js';
import { resolveChain } from '../lib/leaveApproval.js';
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
      const steps = (await db.selectFrom('leave_types').select('approval_steps').where('id', '=', types.CL!).executeTakeFirstOrThrow()).approval_steps;
      await db.insertInto('leave_requests').values({
        company_id: cid, employee_id: e.id, leave_type_id: types.CL!, start_date: d, end_date: d, days: 1, reason: 'Personal work (sample)',
        approval_chain: JSON.stringify(await resolveChain(db, cid, e.id, steps, 1)),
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

  // ---- Talent and service (Phase 5): sample records only, clearly labelled
  if (!(await db.selectFrom('checklist_templates').select('id').where('company_id', '=', cid).executeTakeFirst())) {
    const user = async (email: string) => (await db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirstOrThrow()).id;
    const hrAdmin = await user('hr.admin@demo.peopleos.local');
    const recruiter = await user('recruiter@demo.peopleos.local');
    const teamLead = await user('team.lead@demo.peopleos.local');
    const empUser = await user('employee@demo.peopleos.local');
    const dept = async (code: string) => (await db.selectFrom('departments').select('id').where('company_id', '=', cid).where('code', '=', code).executeTakeFirstOrThrow()).id;
    const eng = await dept('ENG');

    const [onT, offT] = await db.insertInto('checklist_templates').values([
      { company_id: cid, kind: 'ONBOARDING', name: 'Standard onboarding' },
      { company_id: cid, kind: 'OFFBOARDING', name: 'Standard exit' },
    ]).returning('id').execute();
    await db.insertInto('checklist_template_tasks').values([
      { company_id: cid, template_id: onT!.id, title: 'Prepare laptop and accounts', assignee: 'IT', due_offset_days: -2, sort_order: 0 },
      { company_id: cid, template_id: onT!.id, title: 'Collect signed offer letter and ID proof', assignee: 'HR', due_offset_days: 0, sort_order: 1 },
      { company_id: cid, template_id: onT!.id, title: 'Read and acknowledge company policies', assignee: 'EMPLOYEE', due_offset_days: 3, sort_order: 2 },
      { company_id: cid, template_id: onT!.id, title: 'Introduce team and assign a buddy', assignee: 'MANAGER', due_offset_days: 1, sort_order: 3 },
      { company_id: cid, template_id: onT!.id, title: 'Set 90-day goals', assignee: 'MANAGER', due_offset_days: 14, sort_order: 4 },
      { company_id: cid, template_id: offT!.id, title: 'Knowledge transfer and handover', assignee: 'MANAGER', due_offset_days: -5, sort_order: 0 },
      { company_id: cid, template_id: offT!.id, title: 'Return laptop and access card', assignee: 'IT', due_offset_days: 0, sort_order: 1 },
      { company_id: cid, template_id: offT!.id, title: 'Exit interview', assignee: 'HR', due_offset_days: -1, sort_order: 2 },
      { company_id: cid, template_id: offT!.id, title: 'Full and final settlement review', assignee: 'HR', due_offset_days: 15, sort_order: 3 },
    ]).execute();

    // Onboarding for the most recent joiner
    const newest = await db.selectFrom('employees').select(['id', 'date_of_joining']).where('company_id', '=', cid).where('status', '=', 'PROBATION')
      .orderBy('date_of_joining', 'desc').executeTakeFirst();
    if (newest) {
      await db.transaction().execute((trx) => startChecklist(trx, { companyId: cid, employeeId: newest.id, templateId: onT!.id, anchorDate: newest.date_of_joining, userId: hrAdmin, kind: 'ONBOARDING' }));
    }

    // Recruitment: one approved requisition with a small pipeline, one awaiting approval
    const [open] = await db.insertInto('job_requisitions').values([
      { company_id: cid, title: 'Senior Software Engineer (sample)', department_id: eng, openings: 2, employment_type: 'FULL_TIME', status: 'OPEN',
        description: 'Sample requisition for the demo company.', requested_by: recruiter, decided_by: hrAdmin, decided_at: new Date(), decision_note: 'Budget approved (sample)' },
      { company_id: cid, title: 'QA Intern (sample)', department_id: eng, openings: 1, employment_type: 'INTERN', status: 'PENDING_APPROVAL',
        description: 'Sample requisition waiting for approval.', requested_by: recruiter },
    ]).returning('id').execute();
    const cands: [string, string, 'APPLIED' | 'SCREENING' | 'INTERVIEW' | 'OFFER'][] = [
      ['Sample Candidate One', 'candidate.one@example.invalid', 'APPLIED'],
      ['Sample Candidate Two', 'candidate.two@example.invalid', 'SCREENING'],
      ['Sample Candidate Three', 'candidate.three@example.invalid', 'INTERVIEW'],
      ['Sample Candidate Four', 'candidate.four@example.invalid', 'OFFER'],
    ];
    for (const [name, email, stage] of cands) {
      const row = await db.insertInto('candidates').values({ company_id: cid, requisition_id: open!.id, full_name: name, email, stage, source: 'JOB_BOARD', created_by: recruiter, notes: 'Demo data' })
        .returning('id').executeTakeFirstOrThrow();
      await db.insertInto('candidate_stage_events').values({ company_id: cid, candidate_id: row.id, from_stage: null, to_stage: 'APPLIED', created_by: recruiter }).execute();
      if (stage !== 'APPLIED') await db.insertInto('candidate_stage_events').values({ company_id: cid, candidate_id: row.id, from_stage: 'APPLIED', to_stage: stage, created_by: recruiter }).execute();
      if (stage === 'INTERVIEW') {
        await db.insertInto('interviews').values({ company_id: cid, candidate_id: row.id, round_name: 'Technical round', scheduled_at: new Date(Date.now() + 2 * 86400_000), interviewer_user_id: teamLead, created_by: recruiter }).execute();
      }
    }

    // Policies (sample text, published) and an announcement
    const pol = await db.insertInto('policies').values([
      { company_id: cid, title: 'Leave policy (sample)', category: 'LEAVE', requires_ack: true, status: 'PUBLISHED', current_version: 1, created_by: hrAdmin,
        draft_body: SAMPLE_LEAVE_POLICY },
      { company_id: cid, title: 'Attendance and working hours (sample)', category: 'ATTENDANCE', requires_ack: false, status: 'PUBLISHED', current_version: 1, created_by: hrAdmin,
        draft_body: SAMPLE_ATTENDANCE_POLICY },
    ]).returning(['id', 'draft_body']).execute();
    await db.insertInto('policy_versions').values(pol.map((p) => ({ company_id: cid, policy_id: p.id, version: 1, body: p.draft_body, effective_from: `${year}-01-01`, published_by: hrAdmin, change_note: 'Sample policy for the demo company' }))).execute();
    await db.insertInto('announcements').values({ company_id: cid, title: 'Welcome to the PeopleOS demo', body: 'Everything in this company is sample data. Nothing here is sent to anyone or paid to anyone.', pinned: true, created_by: hrAdmin }).execute();

    // A helpdesk ticket from the demo employee
    await db.insertInto('helpdesk_tickets').values({ company_id: cid, raised_by: empUser, category: 'LEAVE', subject: 'How is earned leave credited? (sample)',
      description: 'Sample ticket for the demo company.', priority: 'LOW', due_at: new Date(Date.now() + 120 * 3600_000) }).execute();
    done.push('recruitment pipeline, checklists, policies, an announcement and a helpdesk ticket');
  }
  // ---- Learning (Phase 7): sample catalog, assignments, a certification and skills
  if (!(await db.selectFrom('courses').select('id').where('company_id', '=', cid).executeTakeFirst())) {
    const userId = async (email: string) => (await db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirstOrThrow()).id;
    const hrAdmin = await userId('hr.admin@demo.peopleos.local');
    const empUser = await userId('employee@demo.peopleos.local');
    const me = await db.selectFrom('employees').select('id').where('company_id', '=', cid).where('user_id', '=', empUser).executeTakeFirst();
    const courses = await db.insertInto('courses').values([
      { company_id: cid, title: 'Prevention of sexual harassment awareness (sample)', category: 'COMPLIANCE', delivery: 'VIRTUAL', duration_hours: 2, is_mandatory: true, validity_months: 12,
        description: 'Sample mandatory course for the demo company.', created_by: hrAdmin },
      { company_id: cid, title: 'Information security basics (sample)', category: 'COMPLIANCE', delivery: 'ONLINE', duration_hours: 1.5, is_mandatory: true, validity_months: 12,
        description: 'Sample course: passwords, phishing and handling personal data.', created_by: hrAdmin },
      { company_id: cid, title: 'Giving effective feedback (sample)', category: 'LEADERSHIP', delivery: 'CLASSROOM', duration_hours: 4, created_by: hrAdmin },
      { company_id: cid, title: 'SQL for analysts (sample)', category: 'TECHNICAL', delivery: 'EXTERNAL', provider: 'Sample provider', duration_hours: 12, created_by: hrAdmin },
    ]).returning('id').execute();
    const active = await db.selectFrom('employees').select('id').where('company_id', '=', cid).where('status', 'in', ['ACTIVE', 'PROBATION']).orderBy('employee_code').limit(12).execute();
    const due = (days: number) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
    await db.insertInto('course_enrollments').values(active.map((e, i) => ({
      company_id: cid, course_id: courses[0]!.id, employee_id: e.id, source: 'ASSIGNED' as const, assigned_by: hrAdmin, due_date: due(i % 3 === 0 ? -5 : 20),
    }))).execute();
    if (me) {
      await db.insertInto('course_enrollments').values({ company_id: cid, course_id: courses[1]!.id, employee_id: me.id, source: 'ASSIGNED', assigned_by: hrAdmin, due_date: due(14) })
        .onConflict((oc) => oc.doNothing()).execute();
      await db.insertInto('certifications').values({ company_id: cid, employee_id: me.id, name: 'Sample cloud practitioner certificate', issuer: 'Sample issuer',
        issued_on: `${year - 1}-03-10`, expires_on: due(45), created_by: empUser }).execute();
    }
    const skills = await db.insertInto('skills').values(['TypeScript', 'SQL', 'Data analysis', 'Stakeholder communication', 'Recruiting']
      .map((n, i) => ({ company_id: cid, name: n, category: i < 3 ? 'Technical' : 'Professional' }))).returning('id').execute();
    if (me) await db.insertInto('employee_skills').values([{ company_id: cid, employee_id: me.id, skill_id: skills[0]!.id, level: 3 }, { company_id: cid, employee_id: me.id, skill_id: skills[1]!.id, level: 2 }]).execute();
    done.push('learning catalog, assignments, a certification and skills');
  }
  // ---- Income tax: one UNVERIFIED illustrative rule set for the current financial year (demo company only)
  const fyStart = Number(today.slice(5, 7)) >= 4 ? Number(today.slice(0, 4)) : Number(today.slice(0, 4)) - 1;
  const fy = `${fyStart}-${String((fyStart + 1) % 100).padStart(2, '0')}`;
  if (!(await db.selectFrom('income_tax_rule_sets').select('id').where('company_id', '=', cid).where('financial_year', '=', fy).executeTakeFirst())) {
    await db.insertInto('income_tax_rule_sets').values({
      company_id: cid, financial_year: fy, regime: 'NEW', is_default: true,
      notes: 'ILLUSTRATIVE SAMPLE FIGURES FOR THE DEMO COMPANY ONLY. Not the real slabs or rates for any year. NOT verified.',
      params: JSON.stringify({
        slabs: [{ upTo: 40_000_000, rate: 0 }, { upTo: 80_000_000, rate: 500 }, { upTo: 120_000_000, rate: 1000 }, { upTo: 160_000_000, rate: 1500 }, { upTo: null, rate: 2000 }],
        standardDeduction: 5_000_000, rebate: { incomeLimit: 70_000_000, maxRebate: 2_000_000, marginalRelief: true }, cess: 400,
        deductionCaps: [], manualAbove: 500_000_000, roundTo: 'RUPEE',
      }),
    }).execute();
    done.push(`an unverified sample income-tax rule set for ${fy}`);
  }
  return done;
}

const SAMPLE_LEAVE_POLICY = `SAMPLE POLICY FOR THE DEMO COMPANY. Not legal advice; not a statement of statutory entitlements.

1. Casual leave: 12 days per calendar year, credited on 1 January. Half days are allowed. Unused casual leave lapses at year end.
2. Sick leave: 12 days per calendar year. Half days are allowed. A medical certificate may be requested for more than 2 consecutive days.
3. Earned leave: 15 days per year, credited monthly (1.25 days a month). Up to 30 days carry forward to the next year.
4. Leave without pay can be applied when no balance is available. It reduces pay for the days taken.
5. Apply in PeopleOS before the leave where possible. Your reporting manager approves the request.
6. Weekly offs and company holidays inside a leave period are not counted as leave.`;

const SAMPLE_ATTENDANCE_POLICY = `SAMPLE POLICY FOR THE DEMO COMPANY.

1. The General shift runs 09:30 to 18:30, Monday to Friday.
2. Check in and check out in PeopleOS each working day. A check-in more than 15 minutes after shift start is marked late.
3. If you forgot to check in or out, raise an attendance correction with a reason. Your manager approves it.
4. Location and biometric checks are not used in this demo.`;
