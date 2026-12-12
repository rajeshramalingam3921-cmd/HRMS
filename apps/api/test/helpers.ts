import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Role } from '@peopleos/shared';
import { buildApp } from '../src/app.js';
import type { AssistantClient } from '../src/lib/assistant.js';
import type { EmailTransport } from '../src/lib/email.js';
import { hashPassword } from '../src/auth/password.js';
import { loadConfig } from '../src/config.js';
import { createDb, type DB } from '../src/db/index.js';

export const PASSWORD = 'Correct-Horse-9';

export async function setupApp(overrides: Record<string, string> = {}, extra: { assistant?: AssistantClient | null; emailTransport?: EmailTransport } = {}) {
  const config = loadConfig({ ...process.env, ...overrides });
  const db = createDb(config.DATABASE_URL, 5);
  const app = await buildApp({ config, db, assistant: extra.assistant ?? null, emailTransport: extra.emailTransport });
  return { app, db, close: async () => { await app.close(); await db.destroy(); } };
}

let hashCache: string | null = null;
async function pwHash() { return (hashCache ??= await hashPassword(PASSWORD)); }

export interface Tenant {
  companyId: string;
  deptA: string; // Engineering
  deptB: string; // Sales
  branch: string;
  designation: string;
  users: Record<string, { userId: string; email: string; employeeId: string | null }>;
  employees: { manager: string; lead: string; dev: string; sales: string };
}

/**
 * Builds a company with:
 *   manager (ENG, team root) → lead (ENG) → dev (ENG) ; sales (SALES) unrelated.
 * And one user per role. Users DEPARTMENT_MANAGER=manager, TEAM_LEADER=lead, EMPLOYEE=dev.
 */
export async function createTenant(db: DB, label: string): Promise<Tenant> {
  const tag = `${label}${randomUUID().slice(0, 6)}`.replace(/[^A-Za-z0-9]/g, '');
  const company = await db.insertInto('companies').values({ name: `Test ${tag}`, code: tag }).returning('id').executeTakeFirstOrThrow();
  const companyId = company.id;
  const [deptA, deptB] = await db.insertInto('departments').values([
    { company_id: companyId, name: 'Engineering', code: 'ENG' },
    { company_id: companyId, name: 'Sales', code: 'SALES' },
  ]).returning('id').execute();
  const branch = await db.insertInto('branches').values({ company_id: companyId, name: 'HQ', code: 'HQ' }).returning('id').executeTakeFirstOrThrow();
  const designation = await db.insertInto('designations').values({ company_id: companyId, title: 'Engineer' }).returning('id').executeTakeFirstOrThrow();

  const roles: Role[] = ['COMPANY_ADMIN', 'HR_ADMIN', 'HR_EXECUTIVE', 'PAYROLL_MANAGER', 'DEPARTMENT_MANAGER', 'TEAM_LEADER', 'EMPLOYEE', 'RECRUITER', 'AUDITOR'];
  const users: Tenant['users'] = {};
  for (const role of roles) {
    const email = `${role.toLowerCase()}.${tag}@test.local`.toLowerCase();
    const u = await db.insertInto('users').values({ email, full_name: `${role} ${tag}`, password_hash: await pwHash() }).returning('id').executeTakeFirstOrThrow();
    await db.insertInto('company_memberships').values({ user_id: u.id, company_id: companyId, role }).execute();
    users[role] = { userId: u.id, email, employeeId: null };
  }

  const emp = async (code: string, first: string, dept: string, manager: string | null, userId: string | null) =>
    (await db.insertInto('employees').values({
      company_id: companyId, employee_code: code, first_name: first, last_name: tag, department_id: dept, branch_id: branch.id,
      designation_id: designation.id, manager_id: manager, user_id: userId, employment_type: 'FULL_TIME', status: 'ACTIVE',
      date_of_joining: '2024-01-15', personal_phone: '+91 99999 00000', date_of_birth: '1990-05-01',
    }).returning('id').executeTakeFirstOrThrow()).id;

  const manager = await emp('M1', 'Manager', deptA!.id, null, users.DEPARTMENT_MANAGER!.userId);
  const lead = await emp('L1', 'Lead', deptA!.id, manager, users.TEAM_LEADER!.userId);
  const dev = await emp('D1', 'Dev', deptA!.id, lead, users.EMPLOYEE!.userId);
  const sales = await emp('S1', 'Sales', deptB!.id, null, null);
  users.DEPARTMENT_MANAGER!.employeeId = manager;
  users.TEAM_LEADER!.employeeId = lead;
  users.EMPLOYEE!.employeeId = dev;

  return {
    companyId, deptA: deptA!.id, deptB: deptB!.id, branch: branch.id, designation: designation.id, users,
    employees: { manager, lead, dev, sales },
  };
}

export interface Client {
  get: (url: string) => Promise<{ status: number; body: any }>;
  post: (url: string, payload?: unknown) => Promise<{ status: number; body: any }>;
  patch: (url: string, payload?: unknown) => Promise<{ status: number; body: any }>;
  put: (url: string, payload?: unknown) => Promise<{ status: number; body: any }>;
  cookie: string;
  csrf: string;
}

export async function login(app: FastifyInstance, email: string, password = PASSWORD): Promise<Client> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  if (res.statusCode !== 200) throw new Error(`login failed for ${email}: ${res.statusCode} ${res.body}`);
  const setCookie = res.cookies.find((c) => c.name === 'pos_session')!;
  const cookie = `pos_session=${setCookie.value}`;
  const csrf = res.json().csrfToken as string;
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) => {
    const r = await app.inject({ method, url, payload: payload as any, headers: { cookie, 'x-csrf-token': csrf } });
    return { status: r.statusCode, body: r.body ? r.json() : null };
  };
  return {
    cookie, csrf,
    get: (u) => call('GET', u),
    post: (u, p) => call('POST', u, p ?? {}),
    patch: (u, p) => call('PATCH', u, p ?? {}),
    put: (u, p) => call('PUT', u, p ?? {}),
  };
}
