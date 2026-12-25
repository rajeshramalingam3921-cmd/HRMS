import type { Transaction } from 'kysely';
import type { Database } from '../db/types.js';
import { badRequest } from './errors.js';

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Creates a checklist for an employee from a template. Due dates are relative to `anchorDate`. */
export async function startChecklist(trx: Transaction<Database>, p: {
  companyId: string; employeeId: string; templateId: string; anchorDate: string; userId: string; kind: 'ONBOARDING' | 'OFFBOARDING';
}): Promise<string> {
  const tpl = await trx.selectFrom('checklist_templates').select(['id', 'name', 'kind', 'is_active'])
    .where('id', '=', p.templateId).where('company_id', '=', p.companyId).executeTakeFirst();
  if (!tpl || !tpl.is_active) throw badRequest('Choose an active checklist template.', { templateId: 'Not found or inactive' });
  if (tpl.kind !== p.kind) throw badRequest(`Choose an ${p.kind.toLowerCase()} template.`, { templateId: 'Wrong kind of template' });
  const tasks = await trx.selectFrom('checklist_template_tasks').selectAll().where('template_id', '=', tpl.id).orderBy('sort_order').execute();
  const cl = await trx.insertInto('checklists').values({
    company_id: p.companyId, employee_id: p.employeeId, kind: p.kind, template_name: tpl.name, anchor_date: p.anchorDate, started_by: p.userId,
  }).returning('id').executeTakeFirstOrThrow();
  if (tasks.length) {
    await trx.insertInto('checklist_tasks').values(tasks.map((t, i) => ({
      company_id: p.companyId, checklist_id: cl.id, title: t.title, assignee: t.assignee, due_date: addDays(p.anchorDate, t.due_offset_days), sort_order: i,
    }))).execute();
  }
  return cl.id;
}
