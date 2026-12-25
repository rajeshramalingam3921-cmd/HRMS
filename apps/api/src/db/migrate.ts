import { createDb } from './index.js';
import { migrateDownOne, migrateToLatest } from './migrator.js';

const direction = process.argv[2] ?? 'up';
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
if (direction === 'down' && process.env.NODE_ENV === 'production' && process.env.CONFIRM_ROLLBACK !== 'yes') {
  console.error('Refusing to roll back in production without CONFIRM_ROLLBACK=yes (take a verified backup first).');
  process.exit(1);
}

const db = createDb(url, 1);
try {
  const results = direction === 'down' ? await migrateDownOne(db) : await migrateToLatest(db);
  if (results.length === 0) console.log('No migrations to run.');
  for (const r of results) console.log(`${r.direction} ${r.migrationName}: ${r.status}`);
} catch (err) {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
