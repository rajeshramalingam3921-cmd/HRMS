import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { AppConfig } from './config.js';
import type { DB } from './db/index.js';
import { authPlugin } from './auth/plugin.js';
import { AppError } from './lib/errors.js';
import { auditRoutes } from './routes/audit.js';
import { authRoutes } from './routes/auth.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { employeeRoutes } from './routes/employees.js';
import { healthRoutes } from './routes/health.js';
import { orgRoutes } from './routes/org.js';
import { searchRoutes } from './routes/search.js';
import { userRoutes } from './routes/users.js';
import { notificationRoutes } from './routes/notifications.js';
import { leaveRoutes } from './routes/leave.js';
import { attendanceRoutes } from './routes/attendance.js';
import { compensationRoutes } from './routes/compensation.js';
import { payrollRoutes } from './routes/payroll.js';
import { recruitmentRoutes } from './routes/recruitment.js';
import { lifecycleRoutes } from './routes/lifecycle.js';
import { performanceRoutes } from './routes/performance.js';
import { serviceRoutes } from './routes/service.js';
import { reportBuilderRoutes } from './routes/reportBuilder.js';
import { reportRoutes } from './routes/reports.js';
import { learningRoutes } from './routes/learning.js';
import { learningAutomationRoutes } from './routes/learningAutomation.js';
import { taxRoutes } from './routes/tax.js';
import { settlementRoutes } from './routes/settlements.js';
import { privacyRoutes } from './routes/privacy.js';
import { documentRoutes } from './routes/documents.js';
import { assistantRoutes } from './routes/assistant.js';
import { createAnthropicAssistant, type AssistantClient } from './lib/assistant.js';
import { Encryptor } from './lib/crypto.js';
import { EmailService, smtpTransport, type EmailTransport } from './lib/email.js';

const PG_CONSTRAINT_FIELDS: Record<string, [string, string]> = {
  employees_company_id_employee_code_key: ['employeeCode', 'This employee ID is already in use'],
  employees_company_work_email_uq: ['workEmail', 'This work email is already in use'],
  branches_company_id_code_key: ['code', 'This branch code is already in use'],
  departments_company_id_code_key: ['code', 'This department code is already in use'],
  designations_company_id_title_key: ['title', 'This designation already exists'],
  holidays_uq: ['date', 'A holiday already exists on this date'],
  leave_types_company_id_code_key: ['code', 'This leave type code is already in use'],
  shifts_company_id_name_key: ['name', 'A shift with this name already exists'],
  attendance_reg_pending_uq: ['date', 'A correction for this date is already waiting for approval'],
  candidates_requisition_email_key: ['email', 'This candidate has already applied for this requisition'],
  offers_live_uq: ['annualCtc', 'This candidate already has a live offer'],
  checklist_templates_name_key: ['name', 'A template with this name already exists'],
  checklists_open_uq: ['templateId', 'This employee already has an open checklist of this kind'],
  review_cycles_name_key: ['name', 'A review cycle with this name already exists'],
  policies_title_key: ['title', 'A policy with this title already exists'],
  courses_title_key: ['title', 'A course with this title already exists'],
  enrollments_live_uq: ['courseId', 'Already enrolled in this course'],
  final_settlements_live_uq: ['employeeId', 'This employee already has a settlement; cancel it to start again'],
  tax_rule_sets_fy_regime_key: ['regime', 'A rule set for this financial year and regime already exists'],
  skills_name_key: ['name', 'This skill already exists'],
};

export async function buildApp(opts: { config: AppConfig; db: DB; assistant?: AssistantClient | null; emailTransport?: EmailTransport }): Promise<FastifyInstance> {
  const { config, db } = opts;
  const app = Fastify({
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 256 * 1024,
    logger: config.NODE_ENV === 'test' ? false : {
      level: config.NODE_ENV === 'production' ? 'info' : 'debug',
      // Never log credentials or session material.
      redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]', 'res.headers["set-cookie"]'],
    },
  });

  app.decorate('db', db);
  app.decorate('config', config);
  const encryptor = new Encryptor(config.DATA_ENCRYPTION_KEY);
  app.decorate('encryptor', encryptor);
  // Email is off unless EMAIL_DELIVERY=smtp. The worker that sends is started by server.ts.
  app.decorate('email', config.EMAIL_DELIVERY === 'smtp'
    ? new EmailService(db, encryptor, opts.emailTransport ?? smtpTransport(config), config, {
      info: (m) => app.log.info(m), error: (m) => app.log.error(m),
    })
    : null);
  app.addHook('onClose', async () => { await app.email?.stop(); });
  // The assistant is off unless an API key is configured (or a client is injected, e.g. in tests).
  app.decorate('assistant', opts.assistant !== undefined ? opts.assistant
    : config.ANTHROPIC_API_KEY ? createAnthropicAssistant(config.ANTHROPIC_API_KEY, config.AI_ASSISTANT_MODEL) : null);

  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute' });
  await app.register(authPlugin);

  app.setErrorHandler((err: FastifyError & { code?: string; constraint?: string }, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message, fields: err.fields } });
    }
    if (err.statusCode === 429) {
      return reply.code(429).send({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait and try again.' } });
    }
    // PostgreSQL constraint errors → safe, user-facing messages.
    if (err.code === '23505') {
      const mapped = err.constraint ? PG_CONSTRAINT_FIELDS[err.constraint] : undefined;
      return reply.code(409).send({ error: { code: 'CONFLICT', message: mapped?.[1] ?? 'A record with these details already exists.',
        fields: mapped ? { [mapped[0]]: mapped[1] } : undefined } });
    }
    if (err.code === '23P01') {
      return reply.code(409).send({ error: { code: 'OVERLAP', message: 'This overlaps an existing request for the same dates.' } });
    }
    if (err.code === '23503') return reply.code(400).send({ error: { code: 'BAD_REFERENCE', message: 'A referenced record does not exist.' } });
    if (err.code === '23514') return reply.code(400).send({ error: { code: 'CONSTRAINT', message: 'The data violates a business rule.' } });
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: { code: 'BAD_REQUEST', message: err.message } });
    }
    req.log.error(err);
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } }));

  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(orgRoutes);
  await app.register(employeeRoutes);
  await app.register(dashboardRoutes);
  await app.register(auditRoutes);
  await app.register(searchRoutes);
  await app.register(userRoutes);
  await app.register(notificationRoutes);
  await app.register(leaveRoutes);
  await app.register(attendanceRoutes);
  await app.register(compensationRoutes);
  await app.register(payrollRoutes);
  await app.register(recruitmentRoutes);
  await app.register(lifecycleRoutes);
  await app.register(performanceRoutes);
  await app.register(serviceRoutes);
  await app.register(learningRoutes);
  await app.register(learningAutomationRoutes);
  await app.register(taxRoutes);
  await app.register(settlementRoutes);
  await app.register(documentRoutes);
  await app.register(privacyRoutes);
  await app.register(reportRoutes);
  await app.register(reportBuilderRoutes);
  await app.register(assistantRoutes);
  return app;
}
