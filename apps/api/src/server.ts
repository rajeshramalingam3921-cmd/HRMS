import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/index.js';
import { startScheduler } from './lib/scheduler.js';

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const app = await buildApp({ config, db });

let stopScheduler: (() => Promise<void>) | null = null;

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received, shutting down`);
  await stopScheduler?.();
  await app.close();
  await db.destroy();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ port: config.PORT, host: config.HOST });

if (config.SCHEDULED_JOBS) {
  stopScheduler = startScheduler(db, { runAt: config.SCHEDULED_JOBS_TIME, expiryLeadDays: config.EXPIRY_ALERT_LEAD_DAYS }, {
    info: (m) => app.log.info(m), error: (m) => app.log.error(m),
  });
  app.log.info(`daily jobs on: run after ${config.SCHEDULED_JOBS_TIME} company local time`);
}
