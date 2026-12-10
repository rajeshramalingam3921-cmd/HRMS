import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './types.js';

// Return DATE columns as plain 'YYYY-MM-DD' strings to avoid timezone shifts.
pg.types.setTypeParser(1082, (v: string) => v);
// BIGINT counts come back as strings; parse them (counts never exceed 2^53).
pg.types.setTypeParser(20, (v: string) => Number.parseInt(v, 10));

export type DB = Kysely<Database>;

export function createDb(connectionString: string, max = 10): DB {
  return new Kysely<Database>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString, max }),
    }),
  });
}
