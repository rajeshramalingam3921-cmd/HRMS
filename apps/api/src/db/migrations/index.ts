import type { Migration, MigrationProvider } from 'kysely/migration';
import * as m0001 from './0001_foundation.js';
import * as m0002 from './0002_security_admin.js';
import * as m0003 from './0003_leave_attendance.js';

/**
 * Migrations are registered explicitly (rather than read from disk) so they
 * work identically under tsx, vitest and the bundled production build.
 * Append new migrations here; never edit or reorder applied ones.
 */
const migrations: Record<string, Migration> = {
  '0001_foundation': m0001,
  '0002_security_admin': m0002,
  '0003_leave_attendance': m0003,
};

export const migrationProvider: MigrationProvider = {
  getMigrations: async () => migrations,
};
