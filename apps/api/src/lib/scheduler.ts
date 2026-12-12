import { sql } from 'kysely';
import type { DB } from '../db/index.js';
import { localParts } from './calendar.js';
import { runExpiryAlerts } from './expiryAlerts.js';
import { runLearningAutomation } from './learningAutomation.js';

export type DailyJob = 'LEARNING_AUTOMATION' | 'EXPIRY_ALERTS';
export const DAILY_JOBS: DailyJob[] = ['LEARNING_AUTOMATION', 'EXPIRY_ALERTS'];
const MAX_ATTEMPTS = 3;
/** A RUNNING claim older than this is treated as abandoned (the instance stopped mid-run) and may be retried. */
const STALE_MINUTES = 60;

export interface SchedulerOptions { runAt: string; expiryLeadDays: number; now?: Date; ignoreRunTime?: boolean }
export interface JobOutcome { companyId: string; job: DailyJob; status: 'SUCCEEDED' | 'FAILED'; summary?: Record<string, number>; error?: string }
type Log = { info: (msg: string) => void; error: (msg: string) => void };

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

async function execute(db: DB, job: DailyJob, companyId: string, today: string, opts: SchedulerOptions): Promise<Record<string, number>> {
  if (job === 'LEARNING_AUTOMATION') {
    const r = await runLearningAutomation(db, companyId, today, 'SCHEDULED', null);
    return { recertifications: r.recertifications, ruleAssignments: r.ruleAssignments };
  }
  return { ...(await runExpiryAlerts(db, companyId, today, opts.expiryLeadDays)) };
}

/**
 * Runs each daily job once per active company per local calendar day, at or after `runAt` in the
 * company's time zone. The (company, job, date) row is claimed with an insert before the job runs, so
 * any number of API instances or cron invocations can call this: only one runs each job. A failed
 * job is retried on later calls the same day, up to three attempts. Logs carry ids and counts only.
 */
export async function runDueJobs(db: DB, opts: SchedulerOptions, log?: Log): Promise<JobOutcome[]> {
  const out: JobOutcome[] = [];
  const companies = await db.selectFrom('companies').select(['id', 'timezone']).where('status', '=', 'ACTIVE').execute();
  for (const c of companies) {
    const local = localParts(c.timezone, opts.now);
    if (!opts.ignoreRunTime && local.minutes < minutesOf(opts.runAt)) continue;
    for (const job of DAILY_JOBS) {
      const claim = await sql<{ attempts: number }>`
        INSERT INTO scheduled_job_runs (company_id, job, run_date, status) VALUES (${c.id}, ${job}, ${local.date}, 'RUNNING')
        ON CONFLICT (company_id, job, run_date) DO UPDATE
          SET status = 'RUNNING', attempts = scheduled_job_runs.attempts + 1, started_at = now(), finished_at = NULL, error = NULL
          WHERE scheduled_job_runs.attempts < ${MAX_ATTEMPTS} AND (scheduled_job_runs.status = 'FAILED'
            OR (scheduled_job_runs.status = 'RUNNING' AND scheduled_job_runs.started_at < now() - make_interval(mins => ${STALE_MINUTES})))
        RETURNING attempts`.execute(db);
      if (!claim.rows.length) continue;
      const done = db.updateTable('scheduled_job_runs').where('company_id', '=', c.id).where('job', '=', job).where('run_date', '=', local.date);
      try {
        const summary = await execute(db, job, c.id, local.date, opts);
        await done.set({ status: 'SUCCEEDED', summary: JSON.stringify(summary), finished_at: new Date() }).execute();
        out.push({ companyId: c.id, job, status: 'SUCCEEDED', summary });
        log?.info(`scheduled job ${job} for company ${c.id}: ${JSON.stringify(summary)}`);
      } catch (err) {
        const error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
        await done.set({ status: 'FAILED', error, finished_at: new Date() }).execute();
        out.push({ companyId: c.id, job, status: 'FAILED', error });
        log?.error(`scheduled job ${job} for company ${c.id} failed (attempt ${claim.rows[0]!.attempts}): ${error}`);
      }
    }
  }
  return out;
}

/** Starts the in-process daily scheduler: checks every five minutes. Returns a function that stops it. */
export function startScheduler(db: DB, opts: Omit<SchedulerOptions, 'now' | 'ignoreRunTime'>, log: Log, everyMs = 5 * 60_000): () => Promise<void> {
  let running: Promise<unknown> | null = null;
  const tick = () => {
    if (running) return;
    running = runDueJobs(db, opts, log)
      .catch((err) => log.error(`scheduler tick failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => { running = null; });
  };
  const first = setTimeout(tick, 10_000);
  const timer = setInterval(tick, everyMs);
  first.unref();
  timer.unref();
  return async () => {
    clearTimeout(first);
    clearInterval(timer);
    await running;
  };
}
