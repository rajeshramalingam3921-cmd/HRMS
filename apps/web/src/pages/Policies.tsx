import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Megaphone, Pin, Plus } from 'lucide-react';
import { POLICY_CATEGORIES, POLICY_CATEGORY_LABELS, type Announcement, type PolicyDetail, type PolicySummary } from '@peopleos/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errText, useSubmit } from '../lib/forms';
import { formatDate, formatDateTime, todayIn } from '../lib/format';
import { useOrgLookups } from '../lib/hooks';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { TabPanel, Tabs, useUrlTab, type TabDef } from '../components/ui/Tabs';
import { useToast } from '../components/ui/Toast';

const catLabel = (c: string) => POLICY_CATEGORY_LABELS[c as keyof typeof POLICY_CATEGORY_LABELS] ?? c;

function PolicyDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [v, setV] = useState({ title: '', category: 'OTHER', requiresAck: false, draftBody: '' });
  const m = useSubmit(() => api<{ id: string }>('/api/policies', { method: 'POST', body: v }), (r) => navigate(`/policies/${r.id}`));
  return (
    <Dialog open onClose={onClose} title="New policy" size="lg" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="pol-form" loading={m.isPending}>Save draft</Button></>}>
      <form id="pol-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <Field label="Title" required error={m.errors.title}>{(p) => <Input {...p} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}</Field>
        <Field label="Category">{(p) => <Select {...p} value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{POLICY_CATEGORIES.map((c) => <option key={c} value={c}>{POLICY_CATEGORY_LABELS[c]}</option>)}</Select>}</Field>
        <Field label="Policy text" error={m.errors.draftBody} className="sm:col-span-2">{(p) => <Textarea {...p} rows={10} value={v.draftBody} onChange={(e) => setV({ ...v, draftBody: e.target.value })} />}</Field>
        <div className="sm:col-span-2"><Checkbox label="Employees must acknowledge each published version" checked={v.requiresAck} onChange={(e) => setV({ ...v, requiresAck: e.target.checked })} /></div>
      </form>
    </Dialog>
  );
}

function PolicyList() {
  const { can } = useAuth();
  const [creating, setCreating] = useState(false);
  const { data, isPending, error } = useQuery({ queryKey: ['policies'], queryFn: () => api<PolicySummary[]>('/api/policies') });
  const manage = can('policy.manage');
  if (error) return <Alert>{errText(error)}</Alert>;
  return (
    <Card>
      <CardHeader title="Policy library" description="The published version of each company policy."
        actions={manage && <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>New policy</Button>} />
      {isPending ? <div className="p-5"><Skeleton className="h-24" /></div> : !data.length ? <EmptyState icon={BookOpen} title="No policies published" description="Published policies appear here." /> : (
        <ul className="divide-y divide-line">
          {data.map((p) => (
            <li key={p.id}>
              <Link to={`/policies/${p.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-surface-2">
                <div>
                  <p className="font-medium">{p.title}</p>
                  <p className="text-xs text-muted">{catLabel(p.category)}{p.currentVersion ? ` · version ${p.currentVersion}, effective ${formatDate(p.effectiveFrom)}` : ''}</p>
                </div>
                <div className="flex items-center gap-2">
                  {p.status !== 'PUBLISHED' && <Badge>{p.status === 'DRAFT' ? 'Draft' : 'Archived'}</Badge>}
                  {manage && p.requiresAck && p.status === 'PUBLISHED' && <span className="text-xs tabular-nums text-muted">{p.ackCount} acknowledged</span>}
                  {p.requiresAck && p.status === 'PUBLISHED' && (p.acknowledged ? <Badge tone="success">Acknowledged</Badge> : <Badge tone="warning">Please acknowledge</Badge>)}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {creating && <PolicyDialog onClose={() => setCreating(false)} />}
    </Card>
  );
}

function AnnouncementDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { departments } = useOrgLookups();
  const [v, setV] = useState({ title: '', body: '', departmentId: '', pinned: false, expiresOn: '' });
  const m = useSubmit(() => api('/api/announcements', { method: 'POST', body: v }), () => { toast('success', 'Announcement posted in PeopleOS'); void qc.invalidateQueries({ queryKey: ['announcements'] }); onClose(); });
  return (
    <Dialog open onClose={onClose} title="New announcement" size="lg" description="Shown in PeopleOS only. No email or SMS is sent."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="ann-form" loading={m.isPending}>Post</Button></>}>
      <form id="ann-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <Field label="Title" required error={m.errors.title} className="sm:col-span-2">{(p) => <Input {...p} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}</Field>
        <Field label="Message" required error={m.errors.body} className="sm:col-span-2">{(p) => <Textarea {...p} rows={5} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} />}</Field>
        <Field label="Audience">{(p) => <Select {...p} value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}><option value="">Everyone</option>{departments.filter((d) => d.isActive).map((d) => <option key={d.id} value={d.id}>{d.name} only</option>)}</Select>}</Field>
        <Field label="Show until" error={m.errors.expiresOn}>{(p) => <Input {...p} type="date" min={todayIn('Asia/Kolkata')} value={v.expiresOn} onChange={(e) => setV({ ...v, expiresOn: e.target.value })} />}</Field>
        <div className="sm:col-span-2"><Checkbox label="Pin to the top" checked={v.pinned} onChange={(e) => setV({ ...v, pinned: e.target.checked })} /></div>
      </form>
    </Dialog>
  );
}

export function AnnouncementList({ compact }: { compact?: boolean }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const { data, isPending, error } = useQuery({ queryKey: ['announcements'], queryFn: () => api<Announcement[]>('/api/announcements') });
  const archive = useSubmit((id: string) => api(`/api/announcements/${id}/archive`, { method: 'POST' }), () => { toast('success', 'Announcement archived'); void qc.invalidateQueries({ queryKey: ['announcements'] }); });
  const manage = can('announcement.manage') && !compact;
  const list = compact ? data?.slice(0, 3) : data;
  return (
    <Card>
      <CardHeader title="Announcements" actions={manage ? <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>New announcement</Button>
        : compact && data && data.length > 3 ? <Link to="/policies?tab=announcements" className="text-sm underline underline-offset-2">View all</Link> : undefined} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : isPending ? <div className="p-5"><Skeleton className="h-16" /></div> : !list?.length ? (
        compact ? <p className="px-5 pb-5 text-sm text-muted">No announcements right now.</p> : <EmptyState icon={Megaphone} title="No announcements" description="Company and department announcements appear here." />
      ) : (
        <ul className="divide-y divide-line">
          {list.map((a) => (
            <li key={a.id} className="px-5 py-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="flex items-center gap-1.5 font-medium">{a.pinned && <Pin className="size-3.5 text-muted" aria-label="Pinned" />}{a.title}</p>
                <div className="flex items-center gap-2">
                  {a.departmentName && <Badge>{a.departmentName}</Badge>}
                  {manage && <Button size="sm" variant="ghost" loading={archive.isPending && archive.variables === a.id} onClick={() => archive.mutate(a.id)}>Archive</Button>}
                </div>
              </div>
              <p className={`mt-1 whitespace-pre-wrap text-sm text-muted ${compact ? 'line-clamp-2' : ''}`}>{a.body}</p>
              <p className="mt-1 text-xs text-muted">{a.createdBy ?? '—'} · {formatDateTime(a.createdAt)}{a.expiresOn ? ` · until ${formatDate(a.expiresOn)}` : ''}</p>
            </li>
          ))}
        </ul>
      )}
      {creating && <AnnouncementDialog onClose={() => setCreating(false)} />}
    </Card>
  );
}

export function PoliciesPage() {
  const tabs: TabDef<'policies' | 'announcements'>[] = [{ id: 'policies', label: 'Policies' }, { id: 'announcements', label: 'Announcements' }];
  const [tab, setTab] = useUrlTab(tabs, 'policies');
  return (
    <>
      <PageHeader title="Policies & announcements" crumbs={[{ label: 'Home', to: '/' }, { label: 'Policies & announcements' }]} />
      <Tabs tabs={tabs} active={tab} onChange={setTab} label="Sections" />
      <TabPanel id={tab}>{tab === 'policies' ? <PolicyList /> : <AnnouncementList />}</TabPanel>
    </>
  );
}

function EditPolicy({ p }: { p: PolicyDetail }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ title: p.title, category: p.category, requiresAck: p.requiresAck, draftBody: p.draftBody ?? '' });
  const [publish, setPublish] = useState({ open: false, effectiveFrom: todayIn('Asia/Kolkata'), changeNote: '' });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['policy', p.id] }); void qc.invalidateQueries({ queryKey: ['policies'] }); };
  const save = useSubmit(() => api(`/api/policies/${p.id}`, { method: 'PATCH', body: v }), () => { toast('success', 'Draft saved'); refresh(); });
  const pub = useSubmit(async () => {
    await api(`/api/policies/${p.id}`, { method: 'PATCH', body: v });
    return api<{ version: number }>(`/api/policies/${p.id}/publish`, { method: 'POST', body: { effectiveFrom: publish.effectiveFrom, changeNote: publish.changeNote } });
  }, (r) => { toast('success', `Version ${r.version} published`); setPublish({ ...publish, open: false }); refresh(); });
  const archive = useSubmit(() => api(`/api/policies/${p.id}/archive`, { method: 'POST' }), () => { toast('success', 'Policy archived'); refresh(); });
  return (
    <Card>
      <CardHeader title="Edit draft" description="Employees keep seeing the published version until you publish the draft as a new version."
        actions={<div className="flex gap-2">
          {p.status === 'PUBLISHED' && <Button size="sm" variant="ghost" loading={archive.isPending} onClick={() => archive.mutate()}>Archive</Button>}
          <Button size="sm" loading={save.isPending} onClick={() => save.mutate()}>Save draft</Button>
          <Button size="sm" variant="primary" onClick={() => setPublish({ ...publish, open: true })}>Publish…</Button>
        </div>} />
      <div className="grid gap-4 px-5 pb-5 sm:grid-cols-2">
        {(save.error || archive.error) && <div className="sm:col-span-2"><Alert>{save.error ?? archive.error}</Alert></div>}
        <Field label="Title" required error={save.errors.title}>{(f) => <Input {...f} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}</Field>
        <Field label="Category">{(f) => <Select {...f} value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{POLICY_CATEGORIES.map((c) => <option key={c} value={c}>{POLICY_CATEGORY_LABELS[c]}</option>)}</Select>}</Field>
        <Field label="Draft text" className="sm:col-span-2" error={save.errors.draftBody}>{(f) => <Textarea {...f} rows={12} value={v.draftBody} onChange={(e) => setV({ ...v, draftBody: e.target.value })} />}</Field>
        <div className="sm:col-span-2"><Checkbox label="Employees must acknowledge each published version" checked={v.requiresAck} onChange={(e) => setV({ ...v, requiresAck: e.target.checked })} /></div>
      </div>
      <Dialog open={publish.open} onClose={() => setPublish({ ...publish, open: false })} title={`Publish version ${p.currentVersion + 1}`}
        footer={<><Button onClick={() => setPublish({ ...publish, open: false })}>Cancel</Button><Button variant="primary" loading={pub.isPending} onClick={() => pub.mutate()}>Publish</Button></>}>
        <div className="space-y-4">
          {pub.error && <Alert>{pub.error}</Alert>}
          <Field label="Effective from" required error={pub.errors.effectiveFrom}>{(f) => <Input {...f} type="date" value={publish.effectiveFrom} onChange={(e) => setPublish({ ...publish, effectiveFrom: e.target.value })} />}</Field>
          <Field label="What changed?">{(f) => <Textarea {...f} rows={2} value={publish.changeNote} onChange={(e) => setPublish({ ...publish, changeNote: e.target.value })} />}</Field>
          <p className="text-xs text-muted">Published versions cannot be edited. {v.requiresAck ? 'Everyone will be asked to acknowledge the new version.' : ''}</p>
        </div>
      </Dialog>
    </Card>
  );
}

export function PolicyPage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const { data: p, isPending, error } = useQuery({ queryKey: ['policy', id], queryFn: () => api<PolicyDetail>(`/api/policies/${id}`) });
  const ack = useSubmit(() => api(`/api/policies/${id}/acknowledge`, { method: 'POST' }), () => { toast('success', 'Thank you — acknowledgement recorded'); void qc.invalidateQueries({ queryKey: ['policy', id] }); void qc.invalidateQueries({ queryKey: ['policies'] }); });
  return (
    <>
      <PageHeader title={p?.title ?? 'Policy'} crumbs={[{ label: 'Home', to: '/' }, { label: 'Policies', to: '/policies' }, { label: p?.title ?? '…' }]} />
      {error ? <Alert>{errText(error)}</Alert> : isPending || !p ? <Skeleton className="h-64" /> : (
        <div className="grid gap-5 lg:grid-cols-3">
          <div className="space-y-5 lg:col-span-2">
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
                <p className="text-sm text-muted">{catLabel(p.category)}{p.currentVersion ? ` · version ${p.currentVersion} · effective ${formatDate(p.effectiveFrom)}` : ' · not published yet'}</p>
                {p.requiresAck && p.status === 'PUBLISHED' && (p.acknowledged ? <Badge tone="success">You acknowledged this version</Badge>
                  : <Button size="sm" variant="primary" loading={ack.isPending} onClick={() => ack.mutate()}>I have read and understood this policy</Button>)}
              </div>
              {ack.error && <div className="px-5 pt-4"><Alert>{ack.error}</Alert></div>}
              {p.body ? <div className="whitespace-pre-wrap p-5 text-sm leading-relaxed">{p.body}</div> : <p className="p-5 text-sm text-muted">This policy has not been published.</p>}
            </Card>
            {can('policy.manage') && <EditPolicy key={p.currentVersion} p={p} />}
          </div>
          <Card>
            <CardHeader title="Version history" />
            {!p.versions.length ? <p className="px-5 pb-5 text-sm text-muted">No versions published.</p> : (
              <ol className="space-y-3 px-5 pb-5">{p.versions.map((v) => (
                <li key={v.version} className="border-l-2 border-line pl-3 text-sm">
                  <p className="font-medium">Version {v.version} <span className="font-normal text-muted">· effective {formatDate(v.effectiveFrom)}</span></p>
                  <p className="text-xs text-muted">{v.publishedBy ?? '—'} · {formatDateTime(v.publishedAt)}</p>
                  {v.changeNote && <p className="mt-1 text-muted">{v.changeNote}</p>}
                </li>
              ))}</ol>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
