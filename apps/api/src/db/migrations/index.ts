import type { Migration, MigrationProvider } from 'kysely/migration';
import * as m0001 from './0001_foundation.js';
import * as m0002 from './0002_security_admin.js';
import * as m0003 from './0003_leave_attendance.js';
import * as m0004 from './0004_payroll.js';
import * as m0005 from './0005_talent.js';
import * as m0006 from './0006_learning.js';
import * as m0007 from './0007_income_tax.js';
import * as m0008 from './0008_final_settlement.js';
import * as m0012 from './0012_learning_automation.js';
import * as m0013 from './0013_scheduled_jobs.js';
import * as m0014 from './0014_file_scan_status.js';
import * as m0015 from './0015_anonymisation.js';
import * as m0016 from './0016_email_outbox.js';
import * as m0011 from './0011_report_definitions.js';
import * as m0010 from './0010_leave_approval_chain.js';
import * as m0009 from './0009_documents.js';

/**
 * Migrations are registered explicitly (rather than read from disk) so they
 * work identically under tsx, vitest and the bundled production build.
 * Append new migrations here; never edit or reorder applied ones.
 */
const migrations: Record<string, Migration> = {
  '0001_foundation': m0001,
  '0002_security_admin': m0002,
  '0003_leave_attendance': m0003,
  '0004_payroll': m0004,
  '0005_talent': m0005,
  '0006_learning': m0006,
  '0007_income_tax': m0007,
  '0008_final_settlement': m0008,
  '0009_documents': m0009,
  '0010_leave_approval_chain': m0010,
  '0011_report_definitions': m0011,
  '0012_learning_automation': m0012,
  '0013_scheduled_jobs': m0013,
  '0014_file_scan_status': m0014,
  '0015_anonymisation': m0015,
  '0016_email_outbox': m0016,
};

export const migrationProvider: MigrationProvider = {
  getMigrations: async () => migrations,
};
