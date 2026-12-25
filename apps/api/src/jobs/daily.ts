/**
 * Runs today's daily jobs (learning automation, expiry alerts) for every active company that has not
 * had them yet today. For use with cron or another scheduler instead of SCHEDULED_JOBS=true, e.g.
 *   15 6 * * *  cd /srv/peopleos/apps/api && npm run job:daily
 * It shares the once-a-day claim with the built-in scheduler, so using both never runs a job twice.
 * Exits non-zero if any job failed.
 */
import { createDb } from '../db/index.js';
import { DEFAULT_EXPIRY_LEAD_DAYS } from '../lib/expiryAlerts.js';
import { runDueJobs } from '../lib/scheduler.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const lead = Number(process.env.EXPIRY_ALERT_LEAD_DAYS ?? DEFAULT_EXPIRY_LEAD_DAYS);
if (!Number.isInteger(lead) || lead < 0 || lead > 365) {
  console.error('EXPIRY_ALERT_LEAD_DAYS must be a whole number from 0 to 365');
  process.exit(1);
}
const db = createDb(url, 2);
try {
  const results = await runDueJobs(db, { runAt: '00:00', expiryLeadDays: lead, ignoreRunTime: true }, { info: console.log, error: console.error });
  if (!results.length) console.log('nothing to run: every company has had today\'s jobs');
  if (results.some((r) => r.status === 'FAILED')) process.exitCode = 1;
} finally {
  await db.destroy();
}
