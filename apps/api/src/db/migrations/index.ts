import type { Migration, MigrationProvider } from 'kysely/migration';
import * as m0001 from './0001_foundation.js';

/**
 * Migrations are registered explicitly (rather than read from disk) so they
 * work identically under tsx, vitest and the bundled production build.
 * Append new migrations here; never edit or reorder applied ones.
 */
const migrations: Record<string, Migration> = {
  '0001_foundation': m0001,
};

export const migrationProvider: MigrationProvider = {
  getMigrations: async () => migrations,
};
