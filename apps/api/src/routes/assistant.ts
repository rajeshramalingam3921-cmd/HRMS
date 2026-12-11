import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { assistantQuestionSchema, type AssistantAnswer, type AssistantStatus } from '@peopleos/shared';
import { requirePermission } from '../auth/plugin.js';
import { writeAudit } from '../lib/audit.js';
import { AppError, conflict } from '../lib/errors.js';
import type { PolicyDoc } from '../lib/assistant.js';
import { parse } from '../lib/validate.js';

/** Questions one user may ask per hour (on top of the per-minute request limit). */
const HOURLY_LIMIT = 30;

/**
 * Policy assistant. Grounded only on the caller's company's published
 * policies — content every employee can already read — so it sees no
 * employee, salary or other permission-restricted data. Questions and answers
 * are not stored; the audit log records that a question was asked, never its text.
 */
export async function assistantRoutes(app: FastifyInstance) {
  const { db } = app;

  async function publishedPolicies(companyId: string): Promise<(PolicyDoc & { id: string })[]> {
    const rows = await db.selectFrom('policies as p')
      .innerJoin('policy_versions as v', (j) => j.onRef('v.policy_id', '=', 'p.id').onRef('v.version', '=', 'p.current_version'))
      .select(['p.id', 'p.title', 'p.category', 'v.version', 'v.body', 'v.effective_from'])
      .where('p.company_id', '=', companyId).where('p.status', '=', 'PUBLISHED')
      .orderBy('p.title').execute();
    return rows.map((r, i) => ({ id: r.id, ref: `P${i + 1}`, title: r.title, category: r.category, version: r.version, effectiveFrom: r.effective_from, body: r.body }));
  }

  app.get('/api/assistant/status', async (req): Promise<AssistantStatus> => {
    const auth = requirePermission(req, 'ai.use');
    const policies = await publishedPolicies(auth.companyId);
    if (!app.assistant) return { enabled: false, reason: 'The assistant has not been configured for this installation.', policyCount: policies.length };
    if (!policies.length) return { enabled: false, reason: 'No policies have been published yet, so there is nothing to answer from.', policyCount: 0 };
    return { enabled: true, reason: null, policyCount: policies.length };
  });

  app.post('/api/assistant/ask', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req): Promise<AssistantAnswer> => {
    const auth = requirePermission(req, 'ai.use');
    const { question } = parse(assistantQuestionSchema, req.body);
    if (!app.assistant) throw new AppError(503, 'ASSISTANT_DISABLED', 'The assistant has not been configured for this installation.');
    const policies = await publishedPolicies(auth.companyId);
    if (!policies.length) throw conflict('No policies have been published yet, so there is nothing to answer from.');

    const { recent } = await db.selectFrom('audit_logs').select(sql<number>`count(*)::int`.as('recent'))
      .where('actor_user_id', '=', auth.user.id).where('action', '=', 'assistant.asked')
      .where('created_at', '>', sql<Date>`now() - interval '1 hour'`).executeTakeFirstOrThrow();
    if (recent >= HOURLY_LIMIT) throw new AppError(429, 'RATE_LIMITED', `You can ask up to ${HOURLY_LIMIT} questions an hour. Please try again later.`);

    const company = await db.selectFrom('companies').select('name').where('id', '=', auth.companyId).executeTakeFirstOrThrow();
    let result;
    try {
      result = await app.assistant.ask({ companyName: company.name, policies, question, today: new Date().toISOString().slice(0, 10) });
    } catch (err) {
      req.log.error({ err: err instanceof Error ? err.name : 'unknown' }, 'assistant request failed');
      await writeAudit(db, req, { action: 'assistant.failed', entityType: 'assistant', metadata: { policyCount: policies.length } });
      throw new AppError(502, 'ASSISTANT_UNAVAILABLE', 'The assistant could not answer right now. Please try again, or check the Policies page.');
    }

    const byRef = new Map(policies.map((p) => [p.ref, p]));
    const sources = [...new Set(result.citedRefs)].map((r) => byRef.get(r)).filter((p): p is (typeof policies)[number] => !!p)
      .map((p) => ({ policyId: p.id, title: p.title, version: p.version }));
    const declined = result.refused || !result.answerable;
    // Audit without content: no question or answer text.
    await writeAudit(db, req, { action: 'assistant.asked', entityType: 'assistant',
      metadata: { policyCount: policies.length, sourceCount: sources.length, declined, refused: result.refused } });
    return {
      answer: result.refused ? 'I can’t help with that question. For anything about your own situation, please raise a helpdesk ticket with HR.' : result.answer,
      sources: result.refused ? [] : sources,
      declined,
    };
  });
}
