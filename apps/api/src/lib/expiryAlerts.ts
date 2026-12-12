import { sql } from 'kysely';
import type { DB } from '../db/index.js';
import { notify, notifyEmployee, notifyRoles } from './notify.js';

export interface ExpiryAlertResult { documentsSoon: number; documentsExpired: number; certificationsSoon: number; certificationsExpired: number }
type Alerted = { id: string; employee_id: string; label: string; expires_on: string; stage: 'SOON' | 'EXPIRED'; user_id: string | null };

export const DEFAULT_EXPIRY_LEAD_DAYS = 30;

/**
 * In-app alerts for employee documents and certifications that expire within `leadDays` or have expired.
 *
 * Each stage (SOON, then EXPIRED) is announced once per expiry date: the row remembers the stage and
 * date it last announced, so re-running the same day sends nothing, and a renewed date (a new
 * expiry entered on the certification) is announced afresh. Only active documents, certifications
 * that were not rejected, and employees who have not exited are considered.
 *
 * The employee gets one notification per item. HR Admins and HR Executives get one summary with counts
 * only (no names), since they can open the records themselves within their permissions.
 * Nothing is emailed or texted.
 */
export async function runExpiryAlerts(db: DB, companyId: string, today: string, leadDays = DEFAULT_EXPIRY_LEAD_DAYS): Promise<ExpiryAlertResult> {
  const stage = (t: string) => sql`CASE WHEN ${sql.ref(`${t}.expires_on`)} < ${today}::date THEN 'EXPIRED' ELSE 'SOON' END`;
  const due = (t: string) => {
    const exp = sql.ref(`${t}.expires_on`);
    return sql`${exp} IS NOT NULL AND ${exp} <= ${today}::date + ${leadDays}::int
      AND (${sql.ref(`${t}.expiry_alert_on`)} IS DISTINCT FROM ${exp} OR ${sql.ref(`${t}.expiry_alert_stage`)} IS DISTINCT FROM ${stage(t)})`;
  };
  const { docs, certs } = await db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${'expiry-alerts:' + companyId}))`.execute(trx);
    const docs = await sql<Alerted>`
      UPDATE employee_documents d SET expiry_alert_stage = ${stage('d')}, expiry_alert_on = d.expires_on
      FROM employees e
      WHERE d.company_id = ${companyId} AND e.id = d.employee_id AND e.company_id = d.company_id
        AND d.status = 'ACTIVE' AND e.status <> 'EXITED' AND ${due('d')}
      RETURNING d.id, d.employee_id, d.title AS label, d.expires_on::text AS expires_on, d.expiry_alert_stage AS stage, e.user_id`.execute(trx);
    const certs = await sql<Alerted>`
      UPDATE certifications c SET expiry_alert_stage = ${stage('c')}, expiry_alert_on = c.expires_on
      FROM employees e
      WHERE c.company_id = ${companyId} AND e.id = c.employee_id AND e.company_id = c.company_id
        AND c.status <> 'REJECTED' AND e.status <> 'EXITED' AND ${due('c')}
      RETURNING c.id, c.employee_id, c.name AS label, c.expires_on::text AS expires_on, c.expiry_alert_stage AS stage, e.user_id`.execute(trx);
    return { docs: docs.rows, certs: certs.rows };
  });

  for (const d of docs) {
    await notify(db, {
      companyId, userId: d.user_id, type: 'document.expiry', link: `/employees/${d.employee_id}`,
      title: d.stage === 'EXPIRED' ? `Document expired: ${d.label}` : `Document expiring soon: ${d.label}`,
      body: `${d.stage === 'EXPIRED' ? 'Expired on' : 'Expires on'} ${d.expires_on}. Please upload a renewed copy.`,
    });
  }
  for (const c of certs) {
    await notifyEmployee(db, companyId, c.employee_id, {
      type: 'learning', link: '/learning?tab=certifications',
      title: c.stage === 'EXPIRED' ? `Certification expired: ${c.label}` : `Certification expiring soon: ${c.label}`,
      body: `${c.stage === 'EXPIRED' ? 'Expired on' : 'Expires on'} ${c.expires_on}.`,
    });
  }
  const r: ExpiryAlertResult = {
    documentsSoon: docs.filter((d) => d.stage === 'SOON').length, documentsExpired: docs.filter((d) => d.stage === 'EXPIRED').length,
    certificationsSoon: certs.filter((c) => c.stage === 'SOON').length, certificationsExpired: certs.filter((c) => c.stage === 'EXPIRED').length,
  };
  const parts = [
    r.documentsSoon && `${r.documentsSoon} document(s) expiring within ${leadDays} days`, r.documentsExpired && `${r.documentsExpired} document(s) expired`,
    r.certificationsSoon && `${r.certificationsSoon} certification(s) expiring within ${leadDays} days`, r.certificationsExpired && `${r.certificationsExpired} certification(s) expired`,
  ].filter(Boolean);
  if (parts.length) {
    await notifyRoles(db, companyId, ['HR_ADMIN', 'HR_EXECUTIVE'], { type: 'expiry.summary', title: 'Expiry alerts', body: `${parts.join('; ')}. Employees have been notified in the app.` });
  }
  return r;
}
