import { sql } from 'kysely';
import { createDb } from '../src/db/index.js';
import { migrateToLatest } from '../src/db/migrator.js';

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? 'postgres://peopleos:peopleos_dev@127.0.0.1:5432/peopleos_test';
  // Hard guard: only ever reset a database whose name ends in _test.
  const dbName = new URL(url).pathname.slice(1);
  if (!dbName.endsWith('_test')) throw new Error(`Refusing to reset non-test database "${dbName}"`);
  const db = createDb(url, 1);
  await sql`DROP SCHEMA public CASCADE`.execute(db);
  await sql`CREATE SCHEMA public`.execute(db);
  await migrateToLatest(db);
  await db.destroy();
}
