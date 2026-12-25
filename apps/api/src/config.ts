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
  /**
   * Email is off unless set to smtp. While off, nothing is queued and administrators get one-time
   * links to pass on themselves, as before.
   */
  EMAIL_DELIVERY: z.enum(['off', 'smtp']).default('off'),
  SMTP_HOST: z.string().optional().transform((v) => (v && v.trim() ? v.trim() : undefined)),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  /** true: TLS from the first byte (usually port 465). false: STARTTLS, which is required unless SMTP_REQUIRE_TLS=false. */
  SMTP_SECURE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  SMTP_REQUIRE_TLS: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  SMTP_USER: z.string().optional().transform((v) => (v && v.trim() ? v.trim() : undefined)),
  SMTP_PASSWORD: z.string().optional().transform((v) => (v ? v : undefined)),
  /** Sender, e.g. "PeopleOS <no-reply@example.com>". */
  EMAIL_FROM: z.string().optional().transform((v) => (v && v.trim() ? v.trim() : undefined)),
  /**
   * Optional comma-separated list of recipient domains. When set, mail to any other domain is not
   * sent (logged as skipped) — useful for staging. Addresses in reserved test domains (.local,
   * .test, .example, .invalid, example.com/org/net) are never sent.
   */
  EMAIL_ALLOWED_DOMAINS: z.string().optional().transform((v) =>
    v && v.trim() ? v.split(',').map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean) : undefined),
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
  const c = parsed.data;
  if (c.EMAIL_DELIVERY === 'smtp') {
    const missing = (['SMTP_HOST', 'EMAIL_FROM'] as const).filter((k) => !c[k]);
    if (c.SMTP_USER && !c.SMTP_PASSWORD) missing.push('SMTP_PASSWORD' as never);
    if (missing.length) throw new Error(`Invalid environment configuration: EMAIL_DELIVERY=smtp needs ${missing.join(', ')}`);
  }
  return c;
}
