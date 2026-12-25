import type { DB } from '../db/index.js';

/** In-app notification only. No email or SMS is sent by PeopleOS. */
export async function notify(db: DB, n: { companyId: string; userId: string | null | undefined; type: string; title: string; body?: string; link?: string }) {
  if (!n.userId) return;
  await db.insertInto('notifications').values({
    company_id: n.companyId, user_id: n.userId, type: n.type, title: n.title.slice(0, 200), body: n.body?.slice(0, 1000) ?? null, link: n.link ?? null,
  }).execute();
}

/** Notify the user linked to an employee record, if any. */
export async function notifyEmployee(db: DB, companyId: string, employeeId: string, n: { type: string; title: string; body?: string; link?: string }) {
  const e = await db.selectFrom('employees').select('user_id').where('id', '=', employeeId).where('company_id', '=', companyId).executeTakeFirst();
  await notify(db, { companyId, userId: e?.user_id, ...n });
}

/** Notify every active member holding one of the given roles. */
export async function notifyRoles(db: DB, companyId: string, roles: string[], n: { type: string; title: string; body?: string; link?: string }) {
  const users = await db.selectFrom('company_memberships').select('user_id')
    .where('company_id', '=', companyId).where('status', '=', 'ACTIVE').where('role', 'in', roles as never[]).execute();
  for (const u of users) await notify(db, { companyId, userId: u.user_id, ...n });
}
