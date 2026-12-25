/**
 * Seeds a clearly-labelled DEMO tenant for local development and demos.
 *
 * Safety rails:
 *  - refuses to run when NODE_ENV=production
 *  - requires ALLOW_DEMO_SEED=true
 *  - creates its own companies flagged is_demo=true (names say "Demo") and
 *    refuses to touch a database that already holds the demo company
 *  - never modifies non-demo data
 *
 * Demo user password: DEMO_PASSWORD if set, otherwise a random one printed once.
 */
import { randomBytes } from 'node:crypto';
import type { EmployeeStatus, EmploymentType, Role } from '@peopleos/shared';
import { hashPassword } from '../auth/password.js';
import { createDb, type DB } from './index.js';
import { seedDemoModules } from './seed-demo-modules.js';
import { Encryptor } from '../lib/crypto.js';

const FIRST = ['Aarav', 'Diya', 'Vihaan', 'Ananya', 'Arjun', 'Isha', 'Kabir', 'Meera', 'Rohan', 'Saanvi', 'Aditya', 'Kavya',
  'Ishaan', 'Priya', 'Nikhil', 'Riya', 'Karthik', 'Lakshmi', 'Siddharth', 'Neha', 'Varun', 'Pooja', 'Rahul', 'Sneha',
  'Manish', 'Divya', 'Harsh', 'Tanvi', 'Akash', 'Shreya', 'Gautam', 'Nandini', 'Vikram', 'Aditi', 'Suresh', 'Deepa'];
const LAST = ['Sharma', 'Iyer', 'Reddy', 'Nair', 'Patel', 'Gupta', 'Menon', 'Rao', 'Singh', 'Kulkarni', 'Das', 'Joshi',
  'Pillai', 'Verma', 'Chatterjee', 'Bhat', 'Mehta', 'Krishnan'];

export async function seedDemo(db: DB, password: string) {
  const existing = await db.selectFrom('companies').select('id').where('code', '=', 'DEMO').executeTakeFirst();
  if (existing) return null;

  const passwordHash = await hashPassword(password);

  return db.transaction().execute(async (trx) => {
    const company = await trx.insertInto('companies').values({
      name: 'Demo Company (Sample Data)', legal_name: 'Demo Company Private Limited — sample data', code: 'DEMO', is_demo: true,
    }).returning('id').executeTakeFirstOrThrow();
    const other = await trx.insertInto('companies').values({
      name: 'Demo Subsidiary (Sample Data)', code: 'DEMO-SUB', is_demo: true,
    }).returning('id').executeTakeFirstOrThrow();

    const branches = await trx.insertInto('branches').values([
      { company_id: company.id, name: 'Bengaluru HQ', code: 'BLR', city: 'Bengaluru', state: 'Karnataka' },
      { company_id: company.id, name: 'Mumbai Office', code: 'BOM', city: 'Mumbai', state: 'Maharashtra' },
      { company_id: company.id, name: 'Chennai Office', code: 'MAA', city: 'Chennai', state: 'Tamil Nadu' },
    ]).returning(['id', 'code']).execute();
    const depts = await trx.insertInto('departments').values([
      { company_id: company.id, name: 'Engineering', code: 'ENG' },
      { company_id: company.id, name: 'Human Resources', code: 'HR' },
      { company_id: company.id, name: 'Finance', code: 'FIN' },
      { company_id: company.id, name: 'Sales', code: 'SALES' },
      { company_id: company.id, name: 'Operations', code: 'OPS' },
    ]).returning(['id', 'code']).execute();
    const desigs = await trx.insertInto('designations').values([
      { company_id: company.id, title: 'Chief Executive Officer', level: 10 },
      { company_id: company.id, title: 'Engineering Manager', level: 7 },
      { company_id: company.id, title: 'Team Lead', level: 6 },
      { company_id: company.id, title: 'Senior Software Engineer', level: 5 },
      { company_id: company.id, title: 'Software Engineer', level: 4 },
      { company_id: company.id, title: 'HR Manager', level: 7 },
      { company_id: company.id, title: 'HR Executive', level: 4 },
      { company_id: company.id, title: 'Accountant', level: 4 },
      { company_id: company.id, title: 'Sales Executive', level: 4 },
      { company_id: company.id, title: 'Operations Associate', level: 3 },
    ]).returning(['id', 'title']).execute();
    const d = (code: string) => depts.find((x) => x.code === code)!.id;
    const g = (title: string) => desigs.find((x) => x.title === title)!.id;
    const b = (i: number) => branches[i % branches.length]!.id;

    const mkUser = async (email: string, fullName: string, role: Role, superAdmin = false) => {
      const u = await trx.insertInto('users').values({ email, full_name: fullName, password_hash: passwordHash, is_super_admin: superAdmin })
        .returning('id').executeTakeFirstOrThrow();
      if (!superAdmin) await trx.insertInto('company_memberships').values({ user_id: u.id, company_id: company.id, role }).execute();
      return u.id;
    };

    const users = {
      superAdmin: await mkUser('superadmin@demo.peopleos.local', 'Platform Super Admin', 'SUPER_ADMIN', true),
      companyAdmin: await mkUser('admin@demo.peopleos.local', 'Meera Iyer', 'COMPANY_ADMIN'),
      hrAdmin: await mkUser('hr.admin@demo.peopleos.local', 'Ananya Rao', 'HR_ADMIN'),
      hrExec: await mkUser('hr.exec@demo.peopleos.local', 'Kavya Nair', 'HR_EXECUTIVE'),
      payroll: await mkUser('payroll@demo.peopleos.local', 'Suresh Krishnan', 'PAYROLL_MANAGER'),
      deptManager: await mkUser('eng.manager@demo.peopleos.local', 'Arjun Reddy', 'DEPARTMENT_MANAGER'),
      teamLead: await mkUser('team.lead@demo.peopleos.local', 'Rohan Gupta', 'TEAM_LEADER'),
      employee: await mkUser('employee@demo.peopleos.local', 'Isha Patel', 'EMPLOYEE'),
      recruiter: await mkUser('recruiter@demo.peopleos.local', 'Tanvi Joshi', 'RECRUITER'),
      auditor: await mkUser('auditor@demo.peopleos.local', 'Vikram Mehta', 'AUDITOR'),
    };

    let seq = 1;
    const today = new Date();
    const daysAgo = (n: number) => new Date(today.getTime() - n * 86400_000).toISOString().slice(0, 10);
    const mkEmp = async (o: {
      first: string; last: string; dept: string; desig: string; manager?: string | null; userId?: string | null;
      joinedDaysAgo: number; status?: EmployeeStatus; type?: EmploymentType; exitInDays?: number; branchIdx?: number;
    }) => {
      const code = `DEMO${String(seq++).padStart(4, '0')}`;
      const status = o.status ?? 'ACTIVE';
      const joined = daysAgo(o.joinedDaysAgo);
      const exitDate = o.exitInDays !== undefined ? daysAgo(-o.exitInDays) : null;
      const row = await trx.insertInto('employees').values({
        company_id: company.id, employee_code: code, user_id: o.userId ?? null, first_name: o.first, last_name: o.last,
        work_email: `${o.first}.${o.last}.${code}@demo.peopleos.local`.toLowerCase(),
        branch_id: b(o.branchIdx ?? seq), department_id: d(o.dept), designation_id: g(o.desig), manager_id: o.manager ?? null,
        employment_type: o.type ?? 'FULL_TIME', status, date_of_joining: joined,
        probation_end_date: status === 'PROBATION' ? daysAgo(o.joinedDaysAgo - 180) : null,
        exit_date: exitDate, exit_reason: status === 'EXITED' ? 'Sample data' : null,
        personal_phone: '+91 90000 0' + String(1000 + seq).slice(-4), city: 'Sample City',
        created_by: users.hrAdmin, updated_by: users.hrAdmin,
      }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('employment_events').values({
        company_id: company.id, employee_id: row.id, event_type: 'JOINED', effective_date: joined, details: '{}', created_by: users.hrAdmin,
      }).execute();
      if (status === 'EXITED' && exitDate) {
        await trx.insertInto('employment_events').values({
          company_id: company.id, employee_id: row.id, event_type: 'EXIT', effective_date: exitDate, details: '{}', created_by: users.hrAdmin,
        }).execute();
      }
      return row.id;
    };

    const ceo = await mkEmp({ first: 'Meera', last: 'Iyer', dept: 'OPS', desig: 'Chief Executive Officer', userId: users.companyAdmin, joinedDaysAgo: 2400, branchIdx: 0 });
    const hrMgr = await mkEmp({ first: 'Ananya', last: 'Rao', dept: 'HR', desig: 'HR Manager', manager: ceo, userId: users.hrAdmin, joinedDaysAgo: 1800, branchIdx: 0 });
    await mkEmp({ first: 'Kavya', last: 'Nair', dept: 'HR', desig: 'HR Executive', manager: hrMgr, userId: users.hrExec, joinedDaysAgo: 700 });
    await mkEmp({ first: 'Tanvi', last: 'Joshi', dept: 'HR', desig: 'HR Executive', manager: hrMgr, userId: users.recruiter, joinedDaysAgo: 400 });
    await mkEmp({ first: 'Suresh', last: 'Krishnan', dept: 'FIN', desig: 'Accountant', manager: ceo, userId: users.payroll, joinedDaysAgo: 1500 });
    await mkEmp({ first: 'Vikram', last: 'Mehta', dept: 'FIN', desig: 'Accountant', manager: ceo, userId: users.auditor, joinedDaysAgo: 900 });
    const engMgr = await mkEmp({ first: 'Arjun', last: 'Reddy', dept: 'ENG', desig: 'Engineering Manager', manager: ceo, userId: users.deptManager, joinedDaysAgo: 1600, branchIdx: 0 });
    const lead = await mkEmp({ first: 'Rohan', last: 'Gupta', dept: 'ENG', desig: 'Team Lead', manager: engMgr, userId: users.teamLead, joinedDaysAgo: 1100, branchIdx: 0 });
    await mkEmp({ first: 'Isha', last: 'Patel', dept: 'ENG', desig: 'Software Engineer', manager: lead, userId: users.employee, joinedDaysAgo: 300, branchIdx: 0 });

    // Additional sample employees spread over the last two years.
    const plan: [string, string, EmploymentType, EmployeeStatus, number, number | undefined][] = [];
    for (let i = 0; i < 30; i++) {
      const dept = ['ENG', 'ENG', 'SALES', 'OPS', 'FIN', 'ENG'][i % 6]!;
      const desig = { ENG: i % 3 ? 'Software Engineer' : 'Senior Software Engineer', SALES: 'Sales Executive', OPS: 'Operations Associate', FIN: 'Accountant' }[dept]!;
      const type: EmploymentType = i % 11 === 0 ? 'CONTRACT' : i % 13 === 0 ? 'INTERN' : 'FULL_TIME';
      const joined = 20 + ((i * 47) % 700);
      let status: EmployeeStatus = joined < 120 ? 'PROBATION' : 'ACTIVE';
      let exit: number | undefined;
      if (i % 9 === 4) { status = 'EXITED'; exit = -Math.min(joined - 5, 15 + i * 3); }
      if (i === 7) { status = 'NOTICE_PERIOD'; exit = 20; }
      plan.push([dept, desig, type, status, joined, exit]);
    }
    for (const [i, [dept, desig, type, status, joined, exit]] of plan.entries()) {
      await mkEmp({
        first: FIRST[(i * 7) % FIRST.length]!, last: LAST[(i * 5) % LAST.length]!, dept, desig, type, status,
        joinedDaysAgo: joined, exitInDays: exit, manager: dept === 'ENG' ? (i % 2 ? lead : engMgr) : hrMgr,
      });
    }

    // A tiny second tenant so tenant isolation can be seen in the UI (super admin can switch).
    await trx.insertInto('employees').values({
      company_id: other.id, employee_code: 'SUB0001', first_name: 'Sample', last_name: 'Employee', employment_type: 'FULL_TIME',
      status: 'ACTIVE', date_of_joining: daysAgo(100),
    }).execute();

    return { companyId: company.id };
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to seed demo data when NODE_ENV=production.');
    process.exit(1);
  }
  if (process.env.ALLOW_DEMO_SEED !== 'true') {
    console.error('Set ALLOW_DEMO_SEED=true to seed demo data.');
    process.exit(1);
  }
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL is not set'); process.exit(1); }
  const password = process.env.DEMO_PASSWORD || randomBytes(9).toString('base64url') + 'aA1';
  const db = createDb(url, 1);
  try {
    const created = await seedDemo(db, password);
    if (created) {
      console.log('Demo data created (company code DEMO, all records flagged is_demo).');
      console.log('Demo users: superadmin@, admin@, hr.admin@, hr.exec@, payroll@, eng.manager@, team.lead@, employee@, recruiter@, auditor@ — all @demo.peopleos.local');
      if (!process.env.DEMO_PASSWORD) console.log(`Generated demo password (shown once): ${password}`);
    } else {
      console.log('Demo company already exists; core demo data left unchanged.');
    }
    const key = process.env.DATA_ENCRYPTION_KEY;
    if (!key) throw new Error('DATA_ENCRYPTION_KEY is required to seed encrypted sample bank details.');
    const enc = new Encryptor(key);
    const added = await seedDemoModules(db, (p) => enc.encrypt(p));
    console.log(added.length ? `Demo module data added: ${added.join(', ')}.` : 'Demo module data already present.');
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}
