import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(12),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  TRUST_PROXY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  LOGIN_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10000).default(10),
  LOGIN_MAX_ATTEMPTS: z.coerce.number().int().min(3).max(20).default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  /** 32 random bytes, base64. Encrypts secrets at rest (e.g. MFA seeds). Generate: openssl rand -base64 32 */
  DATA_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
  /** Public origin of the web app, used to build invite and reset links. */
  APP_BASE_URL: z.string().url().default('http://localhost:5173'),
  /** Optional. Enables the policy assistant. Keep it in a secret manager; never commit it. */
  ANTHROPIC_API_KEY: z.string().optional().transform((v) => (v && v.trim() ? v.trim() : undefined)),
  AI_ASSISTANT_MODEL: z.string().min(1).default('claude-opus-5-5'),
  /** Directory for uploaded files (encrypted at rest). Keep it outside any web root and back it up with the database. */
  FILE_STORAGE_DIR: z.string().min(1).default('./var/uploads'),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(50).default(10),
  /** Optional ClamAV daemon (clamd) for scanning uploads. Unset = uploads are stored unscanned and marked so. When set, uploads are refused if it cannot be reached. */
  CLAMAV_HOST: z.string().optional().transform((v) => (v && v.trim() ? v.trim() : undefined)),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  CLAMAV_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
  /** Opt-in built-in daily jobs (learning automation, document and certification expiry alerts). Off by default. */
  SCHEDULED_JOBS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Local time (HH:MM, 24-hour) in each company's time zone after which the daily jobs run. */
  SCHEDULED_JOBS_TIME: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM (24-hour)').default('06:15'),
  /** How many days before expiry employees are told a document or certification is expiring. */
  EXPIRY_ALERT_LEAD_DAYS: z.coerce.number().int().min(0).max(365).default(30),
  ALLOW_DEMO_SEED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    // Print variable names only — never values.
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}
