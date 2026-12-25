import { paiseToDecimal } from '@peopleos/shared';
import type { DB } from '../db/index.js';

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

/**
 * Everything PeopleOS holds about one employee, in a portable JSON document, for the employee's
 * right of access (for example under India's Digital Personal Data Protection Act, 2023) or a
 * request HR handles on their behalf.
 *
 * Deliberately left out, and said so in `notes`: the full bank account number (last four digits
 * only), passwords, MFA secrets and session data, uploaded file contents (listed, downloadable from
 * the Documents tab), payslips of runs that are not locked, and other people's personal data (a
 * manager or approver appears by name only).
 */
export async function buildPersonalData(db: DB, companyId: string, employeeId: string, opts: { includePay: boolean }) {
  const e = await db.selectFrom('employees as e')
    .leftJoin('departments as d', 'd.id', 'e.department_id').leftJoin('branches as b', 'b.id', 'e.branch_id')
    .leftJoin('designations as g', 'g.id', 'e.designation_id').leftJoin('employees as m', 'm.id', 'e.manager_id')
    .leftJoin('users as u', 'u.id', 'e.user_id').leftJoin('companies as c', 'c.id', 'e.company_id')
    .select(['e.id', 'e.employee_code', 'e.first_name', 'e.last_name', 'e.work_email', 'e.work_phone', 'e.personal_email', 'e.personal_phone',
      'e.date_of_birth', 'e.gender', 'e.address_line', 'e.city', 'e.state', 'e.postal_code', 'e.employment_type', 'e.status',
      'e.date_of_joining', 'e.probation_end_date', 'e.confirmation_date', 'e.exit_date', 'e.exit_reason', 'e.user_id',
      'd.name as department', 'b.name as branch', 'g.title as designation', 'm.first_name as m_first', 'm.last_name as m_last',
      'u.email as login_email', 'u.full_name as login_name', 'c.name as company'])
    .where('e.id', '=', employeeId).where('e.company_id', '=', companyId).executeTakeFirstOrThrow();

  const [contacts, bank, events, comp, leave, attendance, payslips, tax, goals, reviews, enrollments, certs, skills, docs, tickets, acks, settlement] = await Promise.all([
    db.selectFrom('emergency_contacts').select(['name', 'relationship', 'phone']).where('company_id', '=', companyId).where('employee_id', '=', employeeId).orderBy('sort_order').execute(),
    db.selectFrom('employee_payment_details').select(['account_holder', 'account_last4', 'ifsc', 'bank_name', 'updated_at']).where('company_id', '=', companyId).where('employee_id', '=', employeeId).executeTakeFirst(),
    db.selectFrom('employment_events').select(['event_type', 'effective_date', 'details', 'created_at']).where('company_id', '=', companyId).where('employee_id', '=', employeeId).orderBy('created_at').execute(),
    db.selectFrom('compensation_revisions').select(['effective_from', 'annual_ctc_paise', 'reason']).where('company_id', '=', companyId).where('employee_id', '=', employeeId).orderBy('effective_from').execute(),
    db.selectFrom('leave_requests as l').innerJoin('leave_types as t', 't.id', 'l.leave_type_id')
      .select(['t.name as type', 'l.start_date', 'l.end_date', 'l.half_day', 'l.days', 'l.reason', 'l.status', 'l.decision_note', 'l.created_at'])
      .where('l.company_id', '=', companyId).where('l.employee_id', '=', employeeId).orderBy('l.start_date').execute(),
    db.selectFrom('attendance_records').select(['date', 'check_in', 'check_out', 'source', 'check_in_ip', 'check_out_ip', 'worked_minutes', 'status'])
      .where('company_id', '=', companyId).where('employee_id', '=', employeeId).orderBy('date').execute(),
    db.selectFrom('payroll_run_employees as p').innerJoin('payroll_runs as r', 'r.id', 'p.run_id')
      .select(['r.period', 'p.payable_days', 'p.lop_days', 'p.gross_paise', 'p.deductions_paise', 'p.net_paise'])
      .where('p.company_id', '=', companyId).where('p.employee_id', '=', employeeId).where('r.status', '=', 'LOCKED').orderBy('r.period').execute(),
    db.selectFrom('tax_declarations').select(['financial_year', 'regime', 'deductions', 'other_income_paise', 'previous_employer_income_paise', 'previous_employer_tds_paise', 'status', 'submitted_at'])
      .where('company_id', '=', companyId).where('employee_id', '=', employeeId).orderBy('financial_year').execute(),
    db.selectFrom('goals').select(['title', 'description', 'weight', 'progress', 'status', 'due_date']).where('company_id', '=', companyId).where('employee_id', '=', employeeId).orderBy('created_at').execute(),
    db.selectFrom('performance_reviews as v').innerJoin('review_cycles as c', 'c.id', 'v.cycle_id')
      .select(['c.name as cycle', 'v.status', 'v.self_rating', 'v.self_comments', 'v.manager_rating', 'v.manager_comments', 'v.acknowledged_at'])
      .where('v.company_id', '=', companyId).where('v.employee_id', '=', employeeId).orderBy('v.created_at').execute(),
    db.selectFrom('course_enrollments as x').innerJoin('courses as c', 'c.id', 'x.course_id')
      .select(['c.title as course', 'x.source', 'x.status', 'x.due_date', 'x.completed_at', 'x.completion_note'])
      .where('x.company_id', '=', companyId).where('x.employee_id', '=', employeeId).orderBy('x.created_at').execute(),
    db.selectFrom('certifications').select(['name', 'issuer', 'credential_id', 'issued_on', 'expires_on', 'status'])
      .where('company_id', '=', companyId).where('employee_id', '=', employeeId).orderBy('issued_on').execute(),
    db.selectFrom('employee_skills as s').innerJoin('skills as k', 'k.id', 's.skill_id').select(['k.name', 's.level'])
      .where('s.company_id', '=', companyId).where('s.employee_id', '=', employeeId).orderBy('k.name').execute(),
    db.selectFrom('employee_documents').select(['category', 'title', 'expires_on', 'status', 'created_at'])
      .where('company_id', '=', companyId).where('employee_id', '=', employeeId).orderBy('created_at').execute(),
    db.selectFrom('helpdesk_tickets').select(['number', 'category', 'subject', 'description', 'status', 'created_at'])
      .where('company_id', '=', companyId)
      .where((eb) => (e.user_id ? eb.or([eb('employee_id', '=', employeeId), eb('raised_by', '=', e.user_id)]) : eb('employee_id', '=', employeeId)))
      .orderBy('created_at').execute(),
    e.user_id
      ? db.selectFrom('policy_acknowledgments as a').innerJoin('policy_versions as v', 'v.id', 'a.policy_version_id').innerJoin('policies as p', 'p.id', 'v.policy_id')
        .select(['p.title', 'v.version', 'a.acknowledged_at']).where('a.company_id', '=', companyId).where('a.user_id', '=', e.user_id).orderBy('a.acknowledged_at').execute()
      : Promise.resolve([]),
    db.selectFrom('final_settlements').select(['status', 'last_working_day', 'net_paise']).where('company_id', '=', companyId).where('employee_id', '=', employeeId)
      .where('status', 'in', ['APPROVED', 'PAID']).executeTakeFirst(),
  ]);

  const inr = (p: number | null | undefined) => (p === null || p === undefined ? null : paiseToDecimal(Number(p)));
  return {
    format: 'peopleos.personal-data.v1',
    generatedAt: new Date().toISOString(),
    company: e.company,
    notes: [
      'This file lists the personal data PeopleOS holds about you in this company. Amounts are in Indian rupees.',
      'Not included: your full bank account number (last four digits shown), passwords, security codes, login sessions, and the contents of uploaded files (they are listed and can be downloaded from your Documents tab).',
      'Payslips are included only for payroll runs that have been finalised, and a final settlement only once approved. Other people appear by name only.',
      'To correct anything, contact HR or raise a helpdesk ticket.',
    ],
    profile: {
      employeeCode: e.employee_code, firstName: e.first_name, lastName: e.last_name, workEmail: e.work_email, workPhone: e.work_phone,
      personalEmail: e.personal_email, personalPhone: e.personal_phone, dateOfBirth: e.date_of_birth, gender: e.gender,
      address: { line: e.address_line, city: e.city, state: e.state, postalCode: e.postal_code },
      department: e.department, branch: e.branch, designation: e.designation,
      manager: e.m_first ? `${e.m_first} ${e.m_last ?? ''}`.trim() : null,
      employmentType: e.employment_type, status: e.status, dateOfJoining: e.date_of_joining, probationEndDate: e.probation_end_date,
      confirmationDate: e.confirmation_date, exitDate: e.exit_date, exitReason: e.exit_reason,
    },
    account: e.user_id ? { loginEmail: e.login_email, name: e.login_name } : null,
    emergencyContacts: contacts,
    bankDetails: !opts.includePay ? null : bank ? { accountHolder: bank.account_holder, accountNumber: `XXXX${bank.account_last4}`, ifsc: bank.ifsc, bankName: bank.bank_name, updatedAt: iso(bank.updated_at) } : null,
    employmentHistory: events.map((x) => ({ event: x.event_type, effectiveDate: x.effective_date, details: x.details, recordedAt: iso(x.created_at) })),
    ...(opts.includePay ? {} : { payOmitted: 'Pay, tax and settlement details are left out because the person who produced this file may not view pay.' }),
    compensation: !opts.includePay ? null : comp.map((c) => ({ effectiveFrom: c.effective_from, annualCtc: inr(c.annual_ctc_paise), reason: c.reason })),
    payslips: !opts.includePay ? null : payslips.map((p) => ({ period: p.period, payableDays: String(p.payable_days), lossOfPayDays: String(p.lop_days), gross: inr(p.gross_paise), deductions: inr(p.deductions_paise), net: inr(p.net_paise) })),
    taxDeclarations: !opts.includePay ? null : tax.map((t) => ({
      financialYear: t.financial_year, regime: t.regime, status: t.status, submittedAt: iso(t.submitted_at),
      deductions: t.deductions.map((d) => ({ section: d.section, description: d.description, amount: inr(d.amount) })),
      otherIncome: inr(t.other_income_paise), previousEmployerIncome: inr(t.previous_employer_income_paise), previousEmployerTds: inr(t.previous_employer_tds_paise),
    })),
    finalSettlement: !opts.includePay ? null : settlement ? { status: settlement.status, lastWorkingDay: settlement.last_working_day, net: inr(settlement.net_paise) } : null,
    leave: leave.map((l) => ({ type: l.type, from: l.start_date, to: l.end_date, halfDay: l.half_day, days: String(l.days), reason: l.reason, status: l.status, decisionNote: l.decision_note, requestedAt: iso(l.created_at) })),
    attendance: attendance.map((a) => ({ date: a.date, checkIn: iso(a.check_in), checkOut: iso(a.check_out), source: a.source, checkInIp: a.check_in_ip, checkOutIp: a.check_out_ip, workedMinutes: a.worked_minutes, status: a.status })),
    goals: goals.map((g) => ({ title: g.title, description: g.description, weight: g.weight, progress: g.progress, status: g.status, dueDate: g.due_date })),
    performanceReviews: reviews.map((r) => ({ cycle: r.cycle, status: r.status, selfRating: r.self_rating, selfComments: r.self_comments, managerRating: r.manager_rating, managerComments: r.manager_comments, acknowledgedAt: iso(r.acknowledged_at) })),
    learning: {
      courses: enrollments.map((x) => ({ course: x.course, source: x.source, status: x.status, dueDate: x.due_date, completedAt: iso(x.completed_at), completionNote: x.completion_note })),
      certifications: certs.map((c) => ({ name: c.name, issuer: c.issuer, credentialId: c.credential_id, issuedOn: c.issued_on, expiresOn: c.expires_on, status: c.status })),
      skills: skills.map((s) => ({ skill: s.name, level: s.level })),
    },
    documents: docs.map((d) => ({ category: d.category, title: d.title, expiresOn: d.expires_on, status: d.status, uploadedAt: iso(d.created_at) })),
    helpdeskTickets: tickets.map((t) => ({ number: t.number, category: t.category, subject: t.subject, description: t.description, status: t.status, raisedAt: iso(t.created_at) })),
    policyAcknowledgments: acks.map((a) => ({ policy: a.title, version: a.version, acknowledgedAt: iso(a.acknowledged_at) })),
  };
}
