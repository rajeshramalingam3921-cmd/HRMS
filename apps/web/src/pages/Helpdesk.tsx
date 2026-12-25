import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LifeBuoy, Lock, Plus } from 'lucide-react';
import {
  TICKET_CATEGORIES, TICKET_CATEGORY_LABELS, TICKET_PRIORITIES, TICKET_SLA_HOURS, TICKET_STATUS_LABELS, TICKET_STATUSES,
  type Ticket, type TicketDetail, type TicketPriority, type TicketStatus,
} from '@peopleos/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errText, useSubmit } from '../lib/forms';
import { formatDateTime, humanize } from '../lib/format';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { TabPanel, Tabs, useUrlTab, type TabDef } from '../components/ui/Tabs';
import { useToast } from '../components/ui/Toast';

const STATUS_TONE: Record<TicketStatus, 'neutral' | 'info' | 'warning' | 'success'> = { OPEN: 'warning', IN_PROGRESS: 'info', WAITING: 'neutral', RESOLVED: 'success', CLOSED: 'neutral' };
const PRIORITY_TONE: Record<TicketPriority, 'neutral' | 'info' | 'warning' | 'danger'> = { LOW: 'neutral', MEDIUM: 'info', HIGH: 'warning', URGENT: 'danger' };
const catLabel = (c: string) => TICKET_CATEGORY_LABELS[c as keyof typeof TICKET_CATEGORY_LABELS] ?? c;

function Due({ t }: { t: Ticket }) {
  if (t.status === 'RESOLVED' || t.status === 'CLOSED') return t.breached ? <Badge tone="danger">Resolved late</Badge> : <Badge tone="success">Within target</Badge>;
  return t.breached ? <Badge tone="danger">Overdue</Badge> : <span className="text-xs tabular-nums text-muted">by {formatDateTime(t.dueAt)}</span>;
}

function NewTicketDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [v, setV] = useState({ category: 'OTHER', subject: '', description: '', priority: 'MEDIUM' as TicketPriority });
  const m = useSubmit(() => api<{ id: string; number: number }>('/api/helpdesk/tickets', { method: 'POST', body: v }), (r) => { toast('success', `Ticket #${r.number} raised`); navigate(`/helpdesk/${r.id}`); });
  return (
    <Dialog open onClose={onClose} title="Ask HR" size="lg"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="ticket-form" loading={m.isPending}>Raise ticket</Button></>}>
      <form id="ticket-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <Field label="Topic" required>{(p) => <Select {...p} value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{TICKET_CATEGORIES.map((c) => <option key={c} value={c}>{TICKET_CATEGORY_LABELS[c]}</option>)}</Select>}</Field>
        <Field label="Priority" hint={`HR aims to resolve within ${TICKET_SLA_HOURS[v.priority]} hours`}>{(p) => (
          <Select {...p} value={v.priority} onChange={(e) => setV({ ...v, priority: e.target.value as TicketPriority })}>{TICKET_PRIORITIES.map((x) => <option key={x} value={x}>{humanize(x.toLowerCase())}</option>)}</Select>)}</Field>
        <Field label="Subject" required error={m.errors.subject} className="sm:col-span-2">{(p) => <Input {...p} value={v.subject} onChange={(e) => setV({ ...v, subject: e.target.value })} />}</Field>
        <Field label="Details" required error={m.errors.description} className="sm:col-span-2">{(p) => <Textarea {...p} rows={6} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}</Field>
        <p className="text-xs text-muted sm:col-span-2">The HR helpdesk team can read this ticket. Don't include passwords or full bank account numbers.</p>
      </form>
    </Dialog>
  );
}

function TicketTable({ view }: { view: 'mine' | 'queue' | 'assigned' }) {
  const [status, setStatus] = useState('active');
  const [creating, setCreating] = useState(false);
  const { data, isPending, error } = useQuery({ queryKey: ['tickets', view, status], queryFn: () => api<Ticket[]>(`/api/helpdesk/tickets?view=${view}&status=${status}`) });
  return (
    <Card>
      <CardHeader title={{ mine: 'My tickets', queue: 'All tickets', assigned: 'Assigned to me' }[view]}
        description={view === 'mine' ? 'Questions you have raised with HR.' : 'Sorted by resolution target, soonest first.'}
        actions={<div className="flex gap-2">
          <Select aria-label="Status filter" className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="active">Open tickets</option><option value="all">All</option>{TICKET_STATUSES.map((s) => <option key={s} value={s}>{TICKET_STATUS_LABELS[s]}</option>)}
          </Select>
          {view === 'mine' && <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>Ask HR</Button>}
        </div>} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : !isPending && !data?.length ? (
        <EmptyState icon={LifeBuoy} title="No tickets" description={view === 'mine' ? 'Ask HR a question and track the answer here.' : 'Nothing in this view.'} />
      ) : (
        <Table caption="Tickets">
          <thead><tr><Th>Ticket</Th>{view !== 'mine' && <Th className="hidden md:table-cell">Raised by</Th>}<Th>Status</Th><Th className="hidden md:table-cell">Priority</Th><Th>Target</Th>{view !== 'mine' && <Th className="hidden lg:table-cell">Assignee</Th>}</tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={view === 'mine' ? 4 : 6} rows={3} /> : data?.map((t) => (
              <tr key={t.id} className="hover:bg-surface-2">
                <Td><Link to={`/helpdesk/${t.id}`} className="font-medium text-ink underline-offset-2 hover:underline">#{t.number} {t.subject}</Link><p className="text-xs text-muted">{catLabel(t.category)} · {formatDateTime(t.createdAt)}</p></Td>
                {view !== 'mine' && <Td className="hidden md:table-cell">{t.raisedBy ?? '—'}</Td>}
                <Td><Badge tone={STATUS_TONE[t.status]}>{TICKET_STATUS_LABELS[t.status]}</Badge></Td>
                <Td className="hidden md:table-cell"><Badge tone={PRIORITY_TONE[t.priority]}>{humanize(t.priority.toLowerCase())}</Badge></Td>
                <Td><Due t={t} /></Td>
                {view !== 'mine' && <Td className="hidden text-muted lg:table-cell">{t.assigneeName ?? 'Unassigned'}</Td>}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {creating && <NewTicketDialog onClose={() => setCreating(false)} />}
    </Card>
  );
}

export function HelpdeskPage() {
  const { can } = useAuth();
  const tabs: TabDef<'mine' | 'queue' | 'assigned'>[] = [
    ...(can('helpdesk.raise') ? [{ id: 'mine' as const, label: 'My tickets' }] : []),
    ...(can('helpdesk.manage') ? [{ id: 'queue' as const, label: 'Queue' }, { id: 'assigned' as const, label: 'Assigned to me' }] : []),
  ];
  const [tab, setTab] = useUrlTab(tabs, tabs[0]?.id ?? 'mine');
  return (
    <>
      <PageHeader title="HR helpdesk" description="Ask HR a question and track it to resolution." crumbs={[{ label: 'Home', to: '/' }, { label: 'Helpdesk' }]} />
      {tabs.length > 1 && <Tabs tabs={tabs} active={tab} onChange={setTab} label="Helpdesk views" />}
      <TabPanel id={tab}><TicketTable key={tab} view={tab} /></TabPanel>
    </>
  );
}

function ManagePanel({ t }: { t: TicketDetail }) {
  const toast = useToast();
  const qc = useQueryClient();
  const agents = useQuery({ queryKey: ['helpdesk-agents'], queryFn: () => api<{ id: string; name: string }[]>('/api/helpdesk/agents') });
  const m = useSubmit((body: Record<string, unknown>) => api(`/api/helpdesk/tickets/${t.id}`, { method: 'PATCH', body }), () => {
    toast('success', 'Ticket updated'); void qc.invalidateQueries({ queryKey: ['ticket', t.id] }); void qc.invalidateQueries({ queryKey: ['tickets'] });
  });
  return (
    <Card>
      <CardHeader title="Manage" />
      <div className="space-y-4 px-5 pb-5">
        {m.error && <Alert>{m.error}</Alert>}
        <Field label="Status">{(p) => <Select {...p} value={t.status} disabled={t.status === 'CLOSED' || m.isPending} onChange={(e) => m.mutate({ status: e.target.value })}>{TICKET_STATUSES.map((s) => <option key={s} value={s}>{TICKET_STATUS_LABELS[s]}</option>)}</Select>}</Field>
        <Field label="Priority" hint="Changing priority recalculates the target from when the ticket was raised">{(p) => <Select {...p} value={t.priority} disabled={t.status === 'CLOSED' || m.isPending} onChange={(e) => m.mutate({ priority: e.target.value })}>{TICKET_PRIORITIES.map((x) => <option key={x} value={x}>{humanize(x.toLowerCase())} ({TICKET_SLA_HOURS[x]} h)</option>)}</Select>}</Field>
        <Field label="Assignee">{(p) => <Select {...p} value={t.assigneeUserId ?? ''} disabled={t.status === 'CLOSED' || m.isPending} onChange={(e) => m.mutate({ assigneeUserId: e.target.value || null })}><option value="">Unassigned</option>{agents.data?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>}</Field>
      </div>
    </Card>
  );
}

export function TicketPage() {
  const { id = '' } = useParams();
  const toast = useToast();
  const qc = useQueryClient();
  const { me } = useAuth();
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const { data: t, isPending, error } = useQuery({ queryKey: ['ticket', id], queryFn: () => api<TicketDetail>(`/api/helpdesk/tickets/${id}`) });
  const reply = useSubmit(() => api(`/api/helpdesk/tickets/${id}/comments`, { method: 'POST', body: { body, isInternal: internal } }), () => {
    setBody(''); setInternal(false); toast('success', internal ? 'Internal note added' : 'Reply sent'); void qc.invalidateQueries({ queryKey: ['ticket', id] }); void qc.invalidateQueries({ queryKey: ['tickets'] });
  });
  const close = useSubmit(() => api(`/api/helpdesk/tickets/${id}/close`, { method: 'POST' }), () => { toast('success', 'Ticket closed'); void qc.invalidateQueries({ queryKey: ['ticket', id] }); });
  const own = t?.raisedByUserId === me?.user.id;
  return (
    <>
      <PageHeader title={t ? `#${t.number} ${t.subject}` : 'Ticket'} crumbs={[{ label: 'Home', to: '/' }, { label: 'Helpdesk', to: '/helpdesk' }, { label: t ? `#${t.number}` : '…' }]}
        actions={t && own && t.status === 'RESOLVED' && <Button size="sm" loading={close.isPending} onClick={() => close.mutate()}>Close ticket</Button>} />
      {error ? <Alert>{errText(error)}</Alert> : isPending || !t ? <Skeleton className="h-64" /> : (
        <div className="grid gap-5 lg:grid-cols-3">
          <div className="space-y-5 lg:col-span-2">
            <Card>
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
                <Badge tone={STATUS_TONE[t.status]}>{TICKET_STATUS_LABELS[t.status]}</Badge>
                <Badge tone={PRIORITY_TONE[t.priority]}>{humanize(t.priority.toLowerCase())}</Badge>
                <span className="text-sm text-muted">{catLabel(t.category)}</span><span className="ml-auto"><Due t={t} /></span>
              </div>
              <div className="p-5">
                <p className="text-xs text-muted">{t.raisedBy ?? '—'} · {formatDateTime(t.createdAt)}</p>
                <p className="mt-2 whitespace-pre-wrap text-sm">{t.description}</p>
              </div>
            </Card>
            <Card>
              <CardHeader title="Conversation" />
              <ol className="space-y-3 px-5">
                {t.comments.length === 0 && <li className="text-sm text-muted">No replies yet.</li>}
                {t.comments.map((c) => (
                  <li key={c.id} className={`rounded-[var(--radius-control)] border p-3 text-sm ${c.isInternal ? 'border-warning/40 bg-warning-soft' : 'border-line'}`}>
                    <p className="flex items-center gap-1.5 text-xs text-muted">{c.isInternal && <Lock className="size-3" aria-hidden />}{c.author ?? '—'} · {formatDateTime(c.createdAt)}{c.isInternal && ' · internal note'}</p>
                    <p className="mt-1 whitespace-pre-wrap">{c.body}</p>
                  </li>
                ))}
              </ol>
              {t.status !== 'CLOSED' ? (
                <form className="space-y-3 p-5" noValidate onSubmit={(e) => { e.preventDefault(); reply.mutate(); }}>
                  {reply.error && <Alert>{reply.error}</Alert>}
                  <Field label={internal ? 'Internal note (HR team only)' : 'Reply'} error={reply.errors.body}>{(p) => <Textarea {...p} rows={4} value={body} onChange={(e) => setBody(e.target.value)} />}</Field>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    {t.canManage ? <Checkbox label="Internal note — not visible to the employee" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> : <span />}
                    <Button type="submit" variant="primary" loading={reply.isPending} disabled={!body.trim()}>{internal ? 'Add note' : 'Send reply'}</Button>
                  </div>
                </form>
              ) : <p className="p-5 text-sm text-muted">This ticket is closed. Raise a new ticket if you need more help.</p>}
            </Card>
          </div>
          <div className="space-y-5">
            {t.canManage && <ManagePanel t={t} />}
            <Card>
              <dl className="space-y-3 p-5 text-sm">
                <div><dt className="text-xs text-muted">Resolution target</dt><dd className="tabular-nums">{formatDateTime(t.dueAt)}</dd></div>
                <div><dt className="text-xs text-muted">First response</dt><dd>{t.firstResponseAt ? formatDateTime(t.firstResponseAt) : '—'}</dd></div>
                <div><dt className="text-xs text-muted">Resolved</dt><dd>{t.resolvedAt ? formatDateTime(t.resolvedAt) : '—'}</dd></div>
                <div><dt className="text-xs text-muted">Assignee</dt><dd>{t.assigneeName ?? 'Unassigned'}</dd></div>
              </dl>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
