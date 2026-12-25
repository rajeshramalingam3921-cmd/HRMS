/**
 * Daily learning automation for every active company: recertification re-assignments and
 * assignment rules. Safe to run more than once a day. Schedule it with cron, for example
 *   15 6 * * *  cd /srv/peopleos/apps/api && npm run job:learning-automation
 * Exits non-zero if any company failed; other companies still run.
 */
import { createDb } from '../db/index.js';
import { localParts } from '../lib/calendar.js';
import { runLearningAutomation } from '../lib/learningAutomation.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const db = createDb(url, 2);
try {
  const companies = await db.selectFrom('companies').select(['id', 'timezone']).where('status', '=', 'ACTIVE').execute();
  for (const c of companies) {
    try {
      const r = await runLearningAutomation(db, c.id, localParts(c.timezone).date, 'SCHEDULED', null);
      // Counts only: no names or other personal data in job output.
      console.log(`company ${c.id}: ${r.recertifications} recertification(s), ${r.ruleAssignments} rule assignment(s)`);
    } catch (err) {
      process.exitCode = 1;
      console.error(`company ${c.id}: failed — ${err instanceof Error ? err.message : String(err)}`);
    }
  }
} finally {
  await db.destroy();
}
