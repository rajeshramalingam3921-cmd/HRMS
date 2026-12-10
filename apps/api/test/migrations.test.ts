import { describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createDb } from '../src/db/index.js';
import { migrateDownAll, migrateToLatest } from '../src/db/migrator.js';

describe('migrations', () => {
  it('roll back fully and re-apply cleanly', async () => {
    const db = createDb(process.env.DATABASE_URL!, 1);
    try {
      await migrateDownAll(db);
      const tables = await sql<{ n: number }>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_name='employees'`.execute(db);
      expect(tables.rows[0]!.n).toBe(0);
      const results = await migrateToLatest(db);
      expect(results.every((r) => r.status === 'Success')).toBe(true);
    } finally {
      await db.destroy();
    }
  });
});
