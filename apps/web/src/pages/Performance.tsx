import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Flag, Plus, Target } from 'lucide-react';
import type { Goal, PerformanceReview, ReviewCycle } from '@peopleos/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errText, useSubmit } from '../lib/forms';
import { formatDate } from '../lib/format';
import { EmployeePicker } from '../components/EmployeePicker';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Field, Input, Select, Textarea } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { TabPanel, Tabs, useUrlTab, type TabDef } from '../components/ui/Tabs';
import { useToast } from '../components/ui/Toast';

const RATING_LABEL: Record<number, string> = { 1: 'Below expectations', 2: 'Partly meets', 3: 'Meets expectations', 4: 'Exceeds', 5: 'Outstanding' };
const REVIEW_STATUS: Record<PerformanceReview['status'], [string, 'neutral' | 'warning' | 'info' | 'success']> = {
  SELF_REVIEW: ['Self-review due', 'warning'], MANAGER_REVIEW: ['With reviewer', 'info'], COMPLETED: ['Completed', 'success'],
};

function RatingInput({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  return (
    <fieldset>
      <legend className="text-[13px] font-medium">Rating <span className="text-danger" aria-hidden>*</span></legend>
      <div className="mt-1.5 grid gap-1.5 sm:grid-cols-5">
        {[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className={`cursor-pointer rounded-[var(--radius-control)] border px-2 py-1.5 text-center text-xs ${value === String(n) ? 'border-primary bg-primary text-on-primary' : 'border-line-strong hover:bg-surface-2'}`}>
            <input type="radio" name="rating" className="sr-only" value={n} checked={value === String(n)} onChange={() => onChange(String(n))} />
            <span className="block text-sm font-semibold">{n}</span>{RATING_LABEL[n]}
          </label>
        ))}
      </div>
      {error && <p className="mt-1 text-xs text-danger" role="alert">{error}</p>}
    </fieldset>
  );
}

function ReviewDialog({ review, mode, onClose }: { review: PerformanceReview; mode: 'self' | 'manager'; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ rating: '', comments: '' });
  const m = useSubmit(() => api(`/api/performance/reviews/${review.id}/${mode}`, { method: 'POST', body: { rating: Number(v.rating) || undefined, comments: v.comments } }), () => {
    toast('success', mode === 'self' ? 'Self-review submitted to your reviewer' : 'Review completed; the employee can now see it');
    void qc.invalidateQueries({ queryKey: ['reviews'] }); onClose();
  });
  return (
    <Dialog open onClose={onClose} size="lg" title={mode === 'self' ? `Self-review: ${review.cycleName}` : `Review ${review.employeeName}`}
      description={mode === 'self' ? `Due ${formatDate(review.selfReviewDue)}. Your reviewer sees this once you submit.` : `${review.cycleName} · due ${formatDate(review.managerReviewDue)}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="review-form" loading={m.isPending}>Submit</Button></>}>
      <form id="review-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        {mode === 'manager' && review.selfComments && (
          <div className="rounded-[var(--radius-control)] bg-surface-2 p-3 text-sm">
            <p className="text-xs font-semibold text-muted">Self-review · {review.selfRating}/5 {review.selfRating ? RATING_LABEL[review.selfRating] : ''}</p>
            <p className="mt-1 whitespace-pre-wrap">{review.selfComments}</p>
          </div>
        )}
        <RatingInput value={v.rating} onChange={(rating) => setV({ ...v, rating })} error={m.errors.rating} />
        <Field label={mode === 'self' ? 'What did you achieve, and what would you do differently?' : 'Evidence and development feedback'} required error={m.errors.comments}>{(p) => (
          <Textarea {...p} rows={7} value={v.comments} onChange={(e) => setV({ ...v, comments: e.target.value })} />)}</Field>
        <p className="text-xs text-muted">Ratings are recorded as written. PeopleOS does not calculate, rank or change pay from them.</p>
      </form>
    </Dialog>
  );
}

function ReviewCard({ r, onAct }: { r: PerformanceReview; onAct: (mode: 'self' | 'manager') => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const ack = useSubmit(() => api(`/api/performance/reviews/${r.id}/acknowledge`, { method: 'POST' }), () => { toast('success', 'Acknowledged'); void qc.invalidateQueries({ queryKey: ['reviews'] }); });
  const [label, tone] = REVIEW_STATUS[r.status];
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3 p-5">
        <div>
          <h3 className="font-semibold">{r.cycleName}</h3>
          <p className="text-sm text-muted">Reviewer: {r.reviewerName ?? 'HR'} · self-review due {formatDate(r.selfReviewDue)}</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={tone}>{label}</Badge>
          {r.canSelfReview && <Button size="sm" variant="primary" onClick={() => onAct('self')}>Write self-review</Button>}
          {r.status === 'COMPLETED' && !r.acknowledgedAt && <Button size="sm" loading={ack.isPending} onClick={() => ack.mutate()}>Acknowledge</Button>}
        </div>
      </div>
      {(r.selfComments || r.managerComments) && (
        <div className="grid gap-4 border-t border-line p-5 text-sm md:grid-cols-2">
          {r.selfComments && <div><p className="text-xs font-semibold text-muted">Your self-review · {r.selfRating}/5</p><p className="mt-1 whitespace-pre-wrap">{r.selfComments}</p></div>}
          {r.managerComments && <div><p className="text-xs font-semibold text-muted">Reviewer's assessment · {r.managerRating}/5 {r.managerRating ? RATING_LABEL[r.managerRating] : ''}</p><p className="mt-1 whitespace-pre-wrap">{r.managerComments}</p>
            {r.acknowledgedAt && <p className="mt-2 text-xs text-muted">Acknowledged {formatDate(r.acknowledgedAt)}</p>}</div>}
          {r.status === 'MANAGER_REVIEW' && <p className="text-muted">Your reviewer's assessment appears here once it is complete.</p>}
        </div>
      )}
    </Card>
  );
}

function MyReviews() {
  const [acting, setActing] = useState<{ r: PerformanceReview; mode: 'self' | 'manager' } | null>(null);
  const { data, isPending, error } = useQuery({ queryKey: ['reviews', 'mine'], queryFn: () => api<PerformanceReview[]>('/api/performance/reviews/mine') });
  if (error) return <Alert>{errText(error)}</Alert>;
  if (isPending) return <Skeleton className="h-40" />;
  if (!data.length) return <Card><EmptyState icon={Flag} title="No reviews yet" description="When HR opens a review cycle, your review appears here." /></Card>;
  return <div className="space-y-4">{data.map((r) => <ReviewCard key={r.id} r={r} onAct={(mode) => setActing({ r, mode })} />)}{acting && <ReviewDialog review={acting.r} mode={acting.mode} onClose={() => setActing(null)} />}</div>;
}

function TeamReviews() {
  const [cycleId, setCycleId] = useState('');
  const [acting, setActing] = useState<PerformanceReview | null>(null);
  const cycles = useQuery({ queryKey: ['review-cycles'], queryFn: () => api<ReviewCycle[]>('/api/performance/cycles') });
  const { data, isPending, error } = useQuery({ queryKey: ['reviews', 'team', cycleId], queryFn: () => api<PerformanceReview[]>(`/api/performance/reviews/team${cycleId ? `?cycleId=${cycleId}` : ''}`) });
  return (
    <Card>
      <CardHeader title="Reviews I am responsible for" description="You can complete reviews where you are the named reviewer."
        actions={<Select aria-label="Cycle" className="w-48" value={cycleId} onChange={(e) => setCycleId(e.target.value)}><option value="">All cycles</option>{cycles.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : !isPending && !data?.length ? <EmptyState icon={Flag} title="No reviews" description="Reviews appear here when a cycle is active." /> : (
        <Table caption="Team reviews">
          <thead><tr><Th>Employee</Th><Th className="hidden md:table-cell">Cycle</Th><Th>Status</Th><Th className="text-right">Self</Th><Th className="text-right">Reviewer</Th><Th><span className="sr-only">Action</span></Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={6} rows={4} /> : data?.map((r) => {
              const [label, tone] = REVIEW_STATUS[r.status];
              return (
                <tr key={r.id}>
                  <Td><span className="font-medium">{r.employeeName}</span><p className="text-xs text-muted">{r.employeeCode} · reviewer {r.reviewerName ?? '—'}</p></Td>
                  <Td className="hidden md:table-cell">{r.cycleName}</Td>
                  <Td><Badge tone={tone}>{label}</Badge></Td>
                  <Td className="text-right tabular-nums">{r.selfRating ?? '—'}</Td>
                  <Td className="text-right tabular-nums">{r.managerRating ?? '—'}</Td>
                  <Td className="text-right">{r.canManagerReview && <Button size="sm" variant="primary" onClick={() => setActing(r)}>Review</Button>}</Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
      {acting && <ReviewDialog review={acting} mode="manager" onClose={() => setActing(null)} />}
    </Card>
  );
}

function GoalDialog({ initial, forTeam, onClose }: { initial?: Goal; forTeam?: boolean; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const cycles = useQuery({ queryKey: ['review-cycles'], queryFn: () => api<ReviewCycle[]>('/api/performance/cycles') });
  const [emp, setEmp] = useState<{ id: string; label: string } | null>(null);
  const [v, setV] = useState({ title: initial?.title ?? '', description: initial?.description ?? '', weight: String(initial?.weight ?? 0), progress: String(initial?.progress ?? 0),
    status: initial?.status ?? 'ACTIVE', dueDate: initial?.dueDate ?? '', cycleId: initial?.cycleId ?? '' });
  const m = useSubmit(() => initial
    ? api(`/api/performance/goals/${initial.id}`, { method: 'PATCH', body: { title: v.title, description: v.description, weight: Number(v.weight), progress: Number(v.progress), status: v.status, dueDate: v.dueDate } })
    : api('/api/performance/goals', { method: 'POST', body: { title: v.title, description: v.description, weight: Number(v.weight), dueDate: v.dueDate, cycleId: v.cycleId, ...(forTeam && emp ? { employeeId: emp.id } : {}) } }),
  () => { toast('success', 'Goal saved'); void qc.invalidateQueries({ queryKey: ['goals'] }); onClose(); });
  return (
    <Dialog open onClose={onClose} title={initial ? 'Update goal' : forTeam ? 'Set a goal for a team member' : 'New goal'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="goal-form" loading={m.isPending} disabled={!initial && forTeam && !emp}>Save</Button></>}>
      <form id="goal-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        {forTeam && !initial && <Field label="Employee" required className="sm:col-span-2">{(p) => <EmployeePicker id={p.id} value={emp} onChange={setEmp} />}</Field>}
        <Field label="Goal" required error={m.errors.title} className="sm:col-span-2">{(p) => <Input {...p} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}</Field>
        <Field label="How will success be measured?" error={m.errors.description} className="sm:col-span-2">{(p) => <Textarea {...p} rows={3} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}</Field>
        <Field label="Weight (%)" error={m.errors.weight}>{(p) => <Input {...p} type="number" min={0} max={100} value={v.weight} onChange={(e) => setV({ ...v, weight: e.target.value })} />}</Field>
        <Field label="Due date" error={m.errors.dueDate}>{(p) => <Input {...p} type="date" value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} />}</Field>
        {!initial && <Field label="Review cycle" className="sm:col-span-2">{(p) => (
          <Select {...p} value={v.cycleId} onChange={(e) => setV({ ...v, cycleId: e.target.value })}><option value="">Not linked</option>
            {cycles.data?.filter((c) => c.status !== 'CLOSED').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>)}</Field>}
        {initial && <>
          <Field label="Progress (%)" error={m.errors.progress}>{(p) => <Input {...p} type="number" min={0} max={100} value={v.progress} onChange={(e) => setV({ ...v, progress: e.target.value })} />}</Field>
          <Field label="Status">{(p) => <Select {...p} value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as Goal['status'] })}><option value="ACTIVE">Active</option><option value="COMPLETED">Completed</option><option value="DROPPED">Dropped</option></Select>}</Field>
        </>}
      </form>
    </Dialog>
  );
}

function Goals({ team }: { team?: boolean }) {
  const [editing, setEditing] = useState<Goal | 'new' | null>(null);
  const { data, isPending, error } = useQuery({ queryKey: ['goals', team ? 'team' : 'mine'], queryFn: () => api<Goal[]>(`/api/performance/goals${team ? '?team=true' : ''}`) });
  const total = data?.filter((g) => g.status === 'ACTIVE').reduce((s, g) => s + g.weight, 0) ?? 0;
  return (
    <Card>
      <CardHeader title={team ? 'Team goals' : 'My goals'} description={!team && data?.length ? `Active goal weights add up to ${total}%.` : undefined}
        actions={<Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>{team ? 'Set goal' : 'Add goal'}</Button>} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : !isPending && !data?.length ? <EmptyState icon={Target} title="No goals yet" description="Agree a few measurable goals with your manager." /> : (
        <Table caption={team ? 'Team goals' : 'My goals'}>
          <thead><tr><Th>Goal</Th>{team && <Th>Employee</Th>}<Th className="hidden md:table-cell">Due</Th><Th className="text-right">Weight</Th><Th>Progress</Th><Th><span className="sr-only">Edit</span></Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={team ? 6 : 5} rows={3} /> : data?.map((g) => (
              <tr key={g.id}>
                <Td><span className={g.status === 'DROPPED' ? 'text-muted line-through' : 'font-medium'}>{g.title}</span>{g.cycleName && <p className="text-xs text-muted">{g.cycleName}</p>}</Td>
                {team && <Td>{g.employeeName}</Td>}
                <Td className="hidden tabular-nums md:table-cell">{formatDate(g.dueDate)}</Td>
                <Td className="text-right tabular-nums">{g.weight}%</Td>
                <Td>
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 w-20 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={g.progress} aria-valuemin={0} aria-valuemax={100} aria-label={`${g.title} progress`}><div className="h-full bg-[var(--color-series-1)]" style={{ width: `${g.progress}%` }} /></div>
                    <span className="text-xs tabular-nums text-muted">{g.progress}%</span>{g.status === 'COMPLETED' && <Badge tone="success">Done</Badge>}
                  </div>
                </Td>
                <Td className="text-right">{g.canEdit && <Button size="sm" variant="ghost" onClick={() => setEditing(g)}>Update</Button>}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {editing && <GoalDialog initial={editing === 'new' ? undefined : editing} forTeam={team} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function CycleDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ name: '', periodStart: '', periodEnd: '', selfReviewDue: '', managerReviewDue: '' });
  const m = useSubmit(() => api('/api/performance/cycles', { method: 'POST', body: v }), () => { toast('success', 'Cycle saved as draft'); void qc.invalidateQueries({ queryKey: ['review-cycles'] }); onClose(); });
  const f = (k: keyof typeof v, label: string, type = 'date') => (
    <Field label={label} required error={m.errors[k]}>{(p) => <Input {...p} type={type} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />}</Field>
  );
  return (
    <Dialog open onClose={onClose} title="New review cycle" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="cycle-form" loading={m.isPending}>Save draft</Button></>}>
      <form id="cycle-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <div className="sm:col-span-2">{f('name', 'Name', 'text')}</div>
        {f('periodStart', 'Period from')}{f('periodEnd', 'Period to')}{f('selfReviewDue', 'Self-reviews due')}{f('managerReviewDue', 'Reviewer assessments due')}
      </form>
    </Dialog>
  );
}

function Cycles() {
  const toast = useToast();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const { data, isPending, error } = useQuery({ queryKey: ['review-cycles'], queryFn: () => api<ReviewCycle[]>('/api/performance/cycles') });
  const act = useSubmit((p: { id: string; action: 'activate' | 'close' }) => api<{ reviews?: number }>(`/api/performance/cycles/${p.id}/${p.action}`, { method: 'POST' }), (r, p) => {
    toast('success', p.action === 'activate' ? `Cycle active: ${r.reviews} reviews opened` : 'Cycle closed'); void qc.invalidateQueries({ queryKey: ['review-cycles'] }); void qc.invalidateQueries({ queryKey: ['reviews'] });
  });
  return (
    <Card>
      <CardHeader title="Review cycles" description="Activating a cycle opens a review for every current employee, with their reporting manager as reviewer."
        actions={<Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>New cycle</Button>} />
      {act.error && <div className="px-5"><Alert>{act.error}</Alert></div>}
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
        <Table caption="Review cycles">
          <thead><tr><Th>Cycle</Th><Th>Period</Th><Th>Status</Th><Th className="text-right">Completed</Th><Th><span className="sr-only">Action</span></Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={5} rows={2} /> : !data?.length ? <tr><Td className="text-muted">No cycles yet.</Td></tr> : data.map((c) => (
              <tr key={c.id}>
                <Td className="font-medium">{c.name}<p className="text-xs font-normal text-muted">Self by {formatDate(c.selfReviewDue)} · reviewer by {formatDate(c.managerReviewDue)}</p></Td>
                <Td className="tabular-nums">{formatDate(c.periodStart)} – {formatDate(c.periodEnd)}</Td>
                <Td>{c.status === 'ACTIVE' ? <Badge tone="success">Active</Badge> : c.status === 'DRAFT' ? <Badge>Draft</Badge> : <Badge tone="info">Closed</Badge>}</Td>
                <Td className="text-right tabular-nums">{c.status === 'DRAFT' ? '—' : `${c.completedCount}/${c.reviewCount}`}</Td>
                <Td className="text-right">
                  {c.status === 'DRAFT' && <Button size="sm" variant="primary" loading={act.isPending && act.variables?.id === c.id} onClick={() => act.mutate({ id: c.id, action: 'activate' })}>Activate</Button>}
                  {c.status === 'ACTIVE' && <Button size="sm" loading={act.isPending && act.variables?.id === c.id} onClick={() => act.mutate({ id: c.id, action: 'close' })}>Close</Button>}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {creating && <CycleDialog onClose={() => setCreating(false)} />}
    </Card>
  );
}

type PerfTab = 'reviews' | 'goals' | 'team' | 'team-goals' | 'cycles';
export function PerformancePage() {
  const { can } = useAuth();
  const reviewer = can('performance.review') || can('performance.manage');
  const tabs: TabDef<PerfTab>[] = [
    ...(can('performance.self') ? [{ id: 'reviews' as const, label: 'My reviews' }, { id: 'goals' as const, label: 'My goals' }] : []),
    ...(reviewer ? [{ id: 'team' as const, label: 'Team reviews' }, { id: 'team-goals' as const, label: 'Team goals' }] : []),
    ...(can('performance.manage') ? [{ id: 'cycles' as const, label: 'Cycles' }] : []),
  ];
  const [tab, setTab] = useUrlTab(tabs, tabs[0]?.id ?? 'reviews');
  return (
    <>
      <PageHeader title="Performance" description="Goals and reviews written by people. Nothing here is scored automatically." crumbs={[{ label: 'Home', to: '/' }, { label: 'Performance' }]} />
      <Tabs tabs={tabs} active={tab} onChange={setTab} label="Performance sections" />
      <TabPanel id={tab}>
        {tab === 'reviews' && <MyReviews />}
        {tab === 'goals' && <Goals />}
        {tab === 'team' && <TeamReviews />}
        {tab === 'team-goals' && <Goals team />}
        {tab === 'cycles' && <Cycles />}
      </TabPanel>
    </>
  );
}
