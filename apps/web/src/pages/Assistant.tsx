import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, Bot, LifeBuoy, Send, User } from 'lucide-react';
import type { AssistantAnswer, AssistantStatus } from '@peopleos/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errText, useSubmit } from '../lib/forms';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Alert, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Field, Textarea } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';

interface Turn { question: string; reply: AssistantAnswer }

const EXAMPLES = ['How many casual leave days do we get in a year?', 'What is the grace period for late check-in?', 'Who approves attendance corrections?'];

export function AssistantPage() {
  const { can } = useAuth();
  const status = useQuery({ queryKey: ['assistant-status'], queryFn: () => api<AssistantStatus>('/api/assistant/status') });
  // Conversation lives in this page only; nothing is stored on the server.
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const m = useSubmit((question: string) => api<AssistantAnswer>('/api/assistant/ask', { method: 'POST', body: { question } }), (reply, question) => {
    setTurns((t) => [...t, { question, reply }]);
    setQ('');
    requestAnimationFrame(() => endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }));
  });
  const ask = (text: string) => { if (text.trim() && !m.isPending) m.mutate(text.trim()); };

  return (
    <>
      <PageHeader title="Policy assistant" description="Ask questions about your company's published policies."
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Policy assistant' }]} />
      {status.error ? <Alert>{errText(status.error)}</Alert> : status.isPending ? <Skeleton className="h-60" /> : !status.data.enabled ? (
        <Card><EmptyState icon={Bot} title="The assistant is not available" description={status.data.reason ?? ''}
          action={<Link to="/policies" className="text-sm font-medium text-ink underline underline-offset-2">Read the policies</Link>} /></Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1fr_18rem]">
          <Card className="flex min-h-[28rem] flex-col">
            <div className="flex-1 space-y-5 p-5" aria-live="polite">
              {!turns.length && (
                <div className="py-6 text-center">
                  <Bot className="mx-auto size-8 text-muted" aria-hidden />
                  <p className="mt-3 font-medium">Ask about leave, attendance, conduct or any published policy</p>
                  <p className="mt-1 text-sm text-muted">Answers are drawn only from {status.data.policyCount} published {status.data.policyCount === 1 ? 'policy' : 'policies'}.</p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    {EXAMPLES.map((e) => <button key={e} type="button" onClick={() => ask(e)} className="rounded-full border border-line-strong px-3 py-1.5 text-sm hover:bg-surface-2">{e}</button>)}
                  </div>
                </div>
              )}
              {turns.map((t, i) => (
                <div key={i} className="space-y-3">
                  <div className="flex justify-end gap-2">
                    <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-ink px-4 py-2.5 text-sm text-white dark:bg-surface-2 dark:text-ink">{t.question}</p>
                    <User className="mt-2 size-4 shrink-0 text-muted" aria-label="You" />
                  </div>
                  <div className="flex gap-2">
                    <Bot className="mt-2 size-4 shrink-0 text-muted" aria-label="Assistant" />
                    <div className="max-w-[85%] rounded-2xl rounded-tl-sm border border-line bg-surface-2 px-4 py-3 text-sm">
                      <p className="whitespace-pre-wrap">{t.reply.answer}</p>
                      {t.reply.sources.length > 0 && (
                        <ul className="mt-3 flex flex-wrap gap-2" aria-label="Sources">
                          {t.reply.sources.map((s) => (
                            <li key={s.policyId}><Link to={`/policies/${s.policyId}`} className="inline-flex items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2 py-1 text-xs hover:bg-surface-2"><BookOpen className="size-3.5" aria-hidden />{s.title} · v{s.version}</Link></li>
                          ))}
                        </ul>
                      )}
                      {t.reply.declined && can('helpdesk.raise') && (
                        <Link to="/helpdesk" className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium underline underline-offset-2"><LifeBuoy className="size-3.5" aria-hidden />Ask HR through the helpdesk</Link>
                      )}
                    </div>
                  </div>
                </div>
              ))}
              {m.isPending && <div className="flex gap-2"><Bot className="mt-2 size-4 text-muted" aria-hidden /><Skeleton className="h-16 w-2/3" /></div>}
              <div ref={endRef} />
            </div>
            <form noValidate className="border-t border-line p-4" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
              {m.error && <div className="mb-3"><Alert>{m.error}</Alert></div>}
              <div className="flex items-end gap-3">
                <Field label="Your question" error={m.errors.question} className="flex-1">{(p) => (
                  <Textarea {...p} rows={2} maxLength={1000} value={q} onChange={(e) => setQ(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(q); } }} placeholder="e.g. Can I carry forward unused leave?" />
                )}</Field>
                <Button type="submit" variant="primary" icon={<Send className="size-4" />} loading={m.isPending} disabled={!q.trim()}>Ask</Button>
              </div>
            </form>
          </Card>
          <aside className="space-y-4 text-sm">
            <Card className="p-5">
              <h2 className="font-semibold">How this works</h2>
              <ul className="mt-2 list-disc space-y-1.5 pl-4 text-muted">
                <li>It reads only published policies — never your records, pay or anyone else's data.</li>
                <li>It explains policy; it does not approve, reject or decide anything. HR and your manager do.</li>
                <li>It can be wrong. Check the linked policy before relying on an answer.</li>
                <li>Your questions are sent to an AI service to generate answers. They are not stored in PeopleOS; only the fact that a question was asked is logged.</li>
              </ul>
            </Card>
          </aside>
        </div>
      )}
    </>
  );
}
