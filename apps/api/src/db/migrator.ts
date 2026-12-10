import { Migrator, NO_MIGRATIONS } from 'kysely/migration';
import type { DB } from './index.js';
import { migrationProvider } from './migrations/index.js';

export function createMigrator(db: DB) {
  return new Migrator({ db, provider: migrationProvider });
}

export async function migrateToLatest(db: DB) {
  const { error, results } = await createMigrator(db).migrateToLatest();
  if (error) throw error instanceof Error ? error : new Error(String(error));
  return results ?? [];
}

export async function migrateDownOne(db: DB) {
  const { error, results } = await createMigrator(db).migrateDown();
  if (error) throw error instanceof Error ? error : new Error(String(error));
  return results ?? [];
}

export async function migrateDownAll(db: DB) {
  const { error, results } = await createMigrator(db).migrateTo(NO_MIGRATIONS);
  if (error) throw error instanceof Error ? error : new Error(String(error));
  return results ?? [];
}
