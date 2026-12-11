import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BriefcaseBusiness, CalendarClock, Check, Plus, Send, UserPlus, Users } from 'lucide-react';
import {
  CANDIDATE_SOURCE_LABELS, CANDIDATE_SOURCES, CANDIDATE_STAGE_LABELS, EMPLOYMENT_TYPE_LABELS, EMPLOYMENT_TYPES, formatPaise,
  RECOMMENDATION_LABELS, RECOMMENDATIONS, REQUISITION_STATUS_LABELS,
  type CandidateDetail, type CandidateStage, type CandidateSummary, type ChecklistTemplate, type EmploymentType, type Interview,
  type Requisition, type RequisitionStatus,
} from '@peopleos/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errText, localInputToIso, useSubmit } from '../lib/forms';
import { formatDate, formatDateTime, humanize } from '../lib/format';
import { useOrgLookups } from '../lib/hooks';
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

const REQ_TONE: Record<RequisitionStatus, 'neutral' | 'info' | 'warning' | 'success' | 'danger'> = {
  DRAFT: 'neutral', PENDING_APPROVAL: 'warning', OPEN: 'success', ON_HOLD: 'warning', CLOSED: 'neutral', REJECTED: 'danger',
};
export function ReqStatus({ status }: { status: RequisitionStatus }) {
  return <Badge tone={REQ_TONE[status]}><span className="size-1.5 rounded-full bg-current" aria-hidden />{REQUISITION_STATUS_LABELS[status]}</Badge>;
}
const STAGE_TONE: Record<CandidateStage, 'neutral' | 'info' | 'warning' | 'success' | 'danger'> = {
  APPLIED: 'neutral', SCREENING: 'info', INTERVIEW: 'info', OFFER: 'warning', HIRED: 'success', REJECTED: 'neutral', WITHDRAWN: 'neutral',
};
function StageBadge({ stage }: { stage: CandidateStage }) { return <Badge tone={STAGE_TONE[stage]}>{CANDIDATE_STAGE_LABELS[stage]}</Badge>; }
const PIPELINE: CandidateStage[] = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED'];

// ---------------------------------------------------------------- Requisitions list
function RequisitionDialog({ initial, onClose }: { initial?: Requisition; onClose: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const { departments, branches, designations } = useOrgLookups();
  const [v, setV] = useState({
    title: initial?.title ?? '', departmentId: initial?.departmentId ?? '', branchId: initial?.branchId ?? '', designationId: initial?.designationId ?? '',
    openings: String(initial?.openings ?? 1), employmentType: (initial?.employmentType ?? 'FULL_TIME') as EmploymentType, description: initial?.description ?? '',
  });
  const m = useSubmit(() => {
    const body = { ...v, openings: Number(v.openings) };
    return initial ? api(`/api/recruitment/requisitions/${initial.id}`, { method: 'PATCH', body }) : api<{ id: string }>('/api/recruitment/requisitions', { method: 'POST', body });
  }, (r) => {
    toast('success', initial ? 'Requisition updated' : 'Requisition saved as draft');
    void qc.invalidateQueries({ queryKey: ['requisitions'] });
    if (initial) { void qc.invalidateQueries({ queryKey: ['requisition', initial.id] }); onClose(); } else navigate(`/recruitment/requisitions/${(r as { id: string }).id}`);
  });
  return (
    <Dialog open onClose={onClose} title={initial ? 'Edit requisition' : 'New job requisition'} size="lg"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="req-form" loading={m.isPending}>{initial ? 'Save' : 'Save draft'}</Button></>}>
      <form id="req-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <Field label="Job title" required error={m.errors.title} className="sm:col-span-2">{(p) => <Input {...p} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}</Field>
        <Field label="Department" error={m.errors.departmentId}>{(p) => (
          <Select {...p} value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}>
            <option value="">—</option>{departments.filter((d) => d.isActive).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>)}</Field>
        <Field label="Location" error={m.errors.branchId}>{(p) => (
          <Select {...p} value={v.branchId} onChange={(e) => setV({ ...v, branchId: e.target.value })}>
            <option value="">—</option>{branches.filter((b) => b.isActive).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>)}</Field>
        <Field label="Designation" error={m.errors.designationId}>{(p) => (
          <Select {...p} value={v.designationId} onChange={(e) => setV({ ...v, designationId: e.target.value })}>
            <option value="">—</option>{designations.filter((d) => d.isActive).map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
          </Select>)}</Field>
        <Field label="Employment type" required>{(p) => (
          <Select {...p} value={v.employmentType} onChange={(e) => setV({ ...v, employmentType: e.target.value as EmploymentType })}>
            {EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{EMPLOYMENT_TYPE_LABELS[t]}</option>)}
          </Select>)}</Field>
        <Field label="Openings" required error={m.errors.openings}>{(p) => <Input {...p} type="number" min={1} max={500} value={v.openings} onChange={(e) => setV({ ...v, openings: e.target.value })} />}</Field>
        <Field label="Description" error={m.errors.description} className="sm:col-span-2">{(p) => <Textarea {...p} rows={5} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

function RequisitionList() {
  const { can } = useAuth();
  const [creating, setCreating] = useState(false);
  const { data, isPending, error } = useQuery({ queryKey: ['requisitions'], queryFn: () => api<Requisition[]>('/api/recruitment/requisitions') });
  return (
    <Card>
      <CardHeader title="Job requisitions" description="A requisition opens for candidates once someone other than the requester approves it."
        actions={can('recruitment.manage') && <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>New requisition</Button>} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : !isPending && !data?.length ? (
        <EmptyState icon={BriefcaseBusiness} title="No requisitions yet" description="Raise a requisition for each role you plan to hire for." />
      ) : (
        <Table caption="Job requisitions">
          <thead><tr><Th>Role</Th><Th>Status</Th><Th className="hidden md:table-cell">Department</Th><Th className="text-right">Openings</Th><Th className="text-right">In pipeline</Th><Th className="hidden text-right lg:table-cell">Hired</Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={6} rows={3} /> : data?.map((r) => {
              const active = (['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER'] as const).reduce((s, k) => s + (r.stageCounts[k] ?? 0), 0);
              return (
                <tr key={r.id} className="hover:bg-surface-2">
                  <Td><Link to={`/recruitment/requisitions/${r.id}`} className="font-medium text-ink underline-offset-2 hover:underline">{r.title}</Link>
                    <p className="text-xs text-muted">{EMPLOYMENT_TYPE_LABELS[r.employmentType as EmploymentType]}{r.branchName ? ` · ${r.branchName}` : ''}</p></Td>
                  <Td><ReqStatus status={r.status} /></Td>
                  <Td className="hidden text-muted md:table-cell">{r.departmentName ?? '—'}</Td>
                  <Td className="text-right tabular-nums">{r.openings}</Td>
                  <Td className="text-right tabular-nums">{active}</Td>
                  <Td className="hidden text-right tabular-nums lg:table-cell">{r.stageCounts.HIRED ?? 0}</Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
      {creating && <RequisitionDialog onClose={() => setCreating(false)} />}
    </Card>
  );
}

// ---------------------------------------------------------------- Interviews (interviewer view)
function FeedbackDialog({ interview, onClose }: { interview: Interview; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ rating: '', recommendation: '', feedback: '' });
  const m = useSubmit(() => api(`/api/recruitment/interviews/${interview.id}/feedback`, { method: 'POST', body: { ...v, rating: Number(v.rating) || undefined, recommendation: v.recommendation || undefined } }), () => {
    toast('success', 'Feedback submitted'); void qc.invalidateQueries({ queryKey: ['interviews-mine'] }); void qc.invalidateQueries({ queryKey: ['candidate'] }); onClose();
  });
  return (
    <Dialog open onClose={onClose} title={`Feedback: ${interview.candidateName}`} description={`${interview.roundName} · ${interview.requisitionTitle}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="fb-form" loading={m.isPending}>Submit feedback</Button></>}>
      <form id="fb-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        <fieldset>
          <legend className="text-[13px] font-medium">Rating <span className="text-danger" aria-hidden>*</span></legend>
          <div className="mt-1.5 flex gap-2">
            {[1, 2, 3, 4, 5].map((n) => (
              <label key={n} className={`flex size-9 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border text-sm font-medium ${v.rating === String(n) ? 'border-primary bg-primary text-on-primary' : 'border-line-strong hover:bg-surface-2'}`}>
                <input type="radio" name="rating" value={n} className="sr-only" checked={v.rating === String(n)} onChange={() => setV({ ...v, rating: String(n) })} />{n}
              </label>
            ))}
          </div>
          {m.errors.rating && <p className="mt-1 text-xs text-danger" role="alert">{m.errors.rating}</p>}
          <p className="mt-1 text-xs text-muted">1 = does not meet the bar, 5 = exceptional</p>
        </fieldset>
        <Field label="Recommendation" required error={m.errors.recommendation}>{(p) => (
          <Select {...p} value={v.recommendation} onChange={(e) => setV({ ...v, recommendation: e.target.value })}>
            <option value="">Choose…</option>{RECOMMENDATIONS.map((r) => <option key={r} value={r}>{RECOMMENDATION_LABELS[r]}</option>)}
          </Select>)}</Field>
        <Field label="Evidence for your rating" required error={m.errors.feedback} hint="Describe what you observed. Feedback is final once submitted.">{(p) => <Textarea {...p} rows={5} value={v.feedback} onChange={(e) => setV({ ...v, feedback: e.target.value })} />}</Field>
        <p className="text-xs text-muted">Your feedback informs a decision made by the hiring team. It does not reject or advance the candidate by itself.</p>
      </form>
    </Dialog>
  );
}

function MyInterviews() {
  const [fb, setFb] = useState<Interview | null>(null);
  const { data, isPending, error } = useQuery({ queryKey: ['interviews-mine'], queryFn: () => api<Interview[]>('/api/recruitment/interviews/mine') });
  return (
    <Card>
      <CardHeader title="My interviews" description="Interviews assigned to you. You see your own feedback only." />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : !isPending && !data?.length ? (
        <EmptyState icon={CalendarClock} title="No interviews assigned" description="When a recruiter assigns you an interview it appears here." />
      ) : (
        <Table caption="My interviews">
          <thead><tr><Th>Candidate</Th><Th>Round</Th><Th>When</Th><Th>Status</Th><Th><span className="sr-only">Action</span></Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={5} rows={2} /> : data?.map((i) => (
              <tr key={i.id}>
                <Td><span className="font-medium">{i.candidateName}</span><p className="text-xs text-muted">{i.requisitionTitle}</p></Td>
                <Td>{i.roundName}<p className="text-xs text-muted">{humanize(i.mode.toLowerCase())} · {i.durationMinutes} min</p></Td>
                <Td className="tabular-nums">{formatDateTime(i.scheduledAt)}</Td>
                <Td>{i.status === 'COMPLETED' ? <Badge tone="success">Feedback {i.rating}/5</Badge> : i.status === 'CANCELLED' ? <Badge>Cancelled</Badge> : <Badge tone="warning">Feedback due</Badge>}</Td>
                <Td className="text-right">{i.status === 'SCHEDULED' && <Button size="sm" onClick={() => setFb(i)}>Give feedback</Button>}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {fb && <FeedbackDialog interview={fb} onClose={() => setFb(null)} />}
    </Card>
  );
}

type RecruitTab = 'requisitions' | 'interviews';
export function RecruitmentPage() {
  const { can } = useAuth();
  const tabs: TabDef<RecruitTab>[] = [
    ...(can('recruitment.read') ? [{ id: 'requisitions' as const, label: 'Requisitions' }] : []),
    ...(can('recruitment.interview') ? [{ id: 'interviews' as const, label: 'My interviews' }] : []),
  ];
  const [tab, setTab] = useUrlTab(tabs, tabs[0]?.id ?? 'interviews');
  return (
    <>
      <PageHeader title="Recruitment" description="Requisitions, candidates, interviews and offers. Every decision is made and recorded by a person." crumbs={[{ label: 'Home', to: '/' }, { label: 'Recruitment' }]} />
      {tabs.length > 1 && <Tabs tabs={tabs} active={tab} onChange={setTab} label="Recruitment sections" />}
      <TabPanel id={tab}>{tab === 'requisitions' ? <RequisitionList /> : <MyInterviews />}</TabPanel>
    </>
  );
}

// ---------------------------------------------------------------- Requisition detail
function CandidateDialog({ requisitionId, onClose }: { requisitionId: string; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ fullName: '', email: '', phone: '', source: 'CAREERS_SITE', currentCompany: '', experienceMonths: '', notes: '' });
  const m = useSubmit(() => api(`/api/recruitment/requisitions/${requisitionId}/candidates`, { method: 'POST', body: {
    ...v, experienceMonths: v.experienceMonths === '' ? null : Number(v.experienceMonths),
  } }), () => { toast('success', 'Candidate added'); void qc.invalidateQueries({ queryKey: ['requisition', requisitionId] }); void qc.invalidateQueries({ queryKey: ['requisitions'] }); onClose(); });
  return (
    <Dialog open onClose={onClose} title="Add candidate" size="lg"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="cand-form" loading={m.isPending}>Add candidate</Button></>}>
      <form id="cand-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <Field label="Full name" required error={m.errors.fullName}>{(p) => <Input {...p} value={v.fullName} onChange={(e) => setV({ ...v, fullName: e.target.value })} />}</Field>
        <Field label="Email" required error={m.errors.email}>{(p) => <Input {...p} type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />}</Field>
        <Field label="Phone" error={m.errors.phone}>{(p) => <Input {...p} type="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} />}</Field>
        <Field label="Source">{(p) => (
          <Select {...p} value={v.source} onChange={(e) => setV({ ...v, source: e.target.value })}>
            {CANDIDATE_SOURCES.map((s) => <option key={s} value={s}>{CANDIDATE_SOURCE_LABELS[s]}</option>)}
          </Select>)}</Field>
        <Field label="Current company" error={m.errors.currentCompany}>{(p) => <Input {...p} value={v.currentCompany} onChange={(e) => setV({ ...v, currentCompany: e.target.value })} />}</Field>
        <Field label="Experience (months)" error={m.errors.experienceMonths}>{(p) => <Input {...p} type="number" min={0} value={v.experienceMonths} onChange={(e) => setV({ ...v, experienceMonths: e.target.value })} />}</Field>
        <Field label="Notes" error={m.errors.notes} className="sm:col-span-2">{(p) => <Textarea {...p} rows={3} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field>
        <p className="text-xs text-muted sm:col-span-2">Record only what the candidate shared for this application. Contact details are visible to the recruitment team only.</p>
      </form>
    </Dialog>
  );
}

function RequisitionActions({ r }: { r: Requisition }) {
  const { can, me } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const act = useSubmit((p: { action: string; note?: string }) => api(`/api/recruitment/requisitions/${r.id}/action`, { method: 'POST', body: p }), (_r, p) => {
    toast('success', `Requisition ${{ submit: 'sent for approval', approve: 'approved', reject: 'rejected', hold: 'put on hold', reopen: 'reopened', close: 'closed' }[p.action]}`);
    setRejecting(false);
    void qc.invalidateQueries({ queryKey: ['requisition', r.id] }); void qc.invalidateQueries({ queryKey: ['requisitions'] });
  });
  if (!can('recruitment.manage')) return null;
  const mine = r.requestedByUserId === me?.user.id;
  const b = (action: string, label: string, variant: 'primary' | 'secondary' = 'secondary') => (
    <Button size="sm" variant={variant} loading={act.isPending && act.variables?.action === action} onClick={() => act.mutate({ action })}>{label}</Button>
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      {act.error && !rejecting && <span className="text-sm text-danger" role="alert">{act.error}</span>}
      {['DRAFT', 'REJECTED'].includes(r.status) && b('submit', 'Send for approval', 'primary')}
      {r.status === 'PENDING_APPROVAL' && (mine ? <span className="text-sm text-muted">Waiting for another approver</span> : <>{b('approve', 'Approve', 'primary')}<Button size="sm" onClick={() => setRejecting(true)}>Reject</Button></>)}
      {r.status === 'OPEN' && b('hold', 'Put on hold')}
      {['ON_HOLD', 'CLOSED'].includes(r.status) && b('reopen', 'Reopen')}
      {['OPEN', 'ON_HOLD', 'DRAFT'].includes(r.status) && b('close', 'Close')}
      <Dialog open={rejecting} onClose={() => setRejecting(false)} title="Reject requisition" size="sm"
        footer={<><Button onClick={() => setRejecting(false)}>Cancel</Button><Button variant="danger" disabled={!note.trim()} loading={act.isPending} onClick={() => act.mutate({ action: 'reject', note })}>Reject</Button></>}>
        {act.error && <Alert>{act.error}</Alert>}
        <Field label="Reason" required hint="The requester sees this reason.">{(p) => <Textarea {...p} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      </Dialog>
    </div>
  );
}

export function RequisitionPage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const { data: r, isPending, error } = useQuery({ queryKey: ['requisition', id], queryFn: () => api<Requisition & { candidates: CandidateSummary[] }>(`/api/recruitment/requisitions/${id}`) });
  const closedOut = r?.candidates.filter((c) => c.stage === 'REJECTED' || c.stage === 'WITHDRAWN') ?? [];
  return (
    <>
      <PageHeader title={r?.title ?? 'Requisition'} crumbs={[{ label: 'Home', to: '/' }, { label: 'Recruitment', to: '/recruitment' }, { label: r?.title ?? '…' }]}
        actions={r && <RequisitionActions r={r} />} />
      {error ? <Alert>{errText(error)}</Alert> : isPending || !r ? <Skeleton className="h-64" /> : (
        <div className="space-y-5">
          <Card>
            <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
              <div><p className="text-xs text-muted">Status</p><div className="mt-1"><ReqStatus status={r.status} /></div></div>
              <div><p className="text-xs text-muted">Department · location</p><p className="mt-1 text-sm">{r.departmentName ?? '—'} · {r.branchName ?? '—'}</p></div>
              <div><p className="text-xs text-muted">Openings</p><p className="mt-1 text-sm tabular-nums">{r.stageCounts.HIRED ?? 0} of {r.openings} filled</p></div>
              <div><p className="text-xs text-muted">Raised by</p><p className="mt-1 text-sm">{r.requestedBy ?? '—'}{r.decidedBy && <span className="block text-xs text-muted">{r.status === 'REJECTED' ? 'Rejected' : 'Approved'} by {r.decidedBy}{r.decidedAt ? `, ${formatDate(r.decidedAt)}` : ''}</span>}</p></div>
              {r.decisionNote && <div className="sm:col-span-2 lg:col-span-4"><Alert tone={r.status === 'REJECTED' ? 'danger' : 'info'} title="Decision note">{r.decisionNote}</Alert></div>}
              {r.description && <p className="whitespace-pre-wrap text-sm text-muted sm:col-span-2 lg:col-span-4">{r.description}</p>}
              {can('recruitment.manage') && !['CLOSED', 'PENDING_APPROVAL'].includes(r.status) && <div className="sm:col-span-2 lg:col-span-4"><Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Edit details</Button></div>}
            </div>
          </Card>
          <Card>
            <CardHeader title="Pipeline" description="Move candidates from their own page. Nothing moves automatically."
              actions={can('recruitment.manage') && r.status === 'OPEN' && <Button size="sm" variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setAdding(true)}>Add candidate</Button>} />
            {!r.candidates.length ? <EmptyState icon={Users} title="No candidates yet" description={r.status === 'OPEN' ? 'Add candidates as applications arrive.' : 'Candidates can be added once the requisition is approved and open.'} /> : (
              <div className="grid gap-3 overflow-x-auto p-4 sm:grid-cols-2 lg:grid-cols-5">
                {PIPELINE.map((stage) => {
                  const list = r.candidates.filter((c) => c.stage === stage);
                  return (
                    <section key={stage} aria-label={CANDIDATE_STAGE_LABELS[stage]} className="min-w-0 rounded-[var(--radius-card)] bg-surface-2 p-2">
                      <h3 className="flex items-center justify-between px-1 pb-2 text-xs font-semibold uppercase tracking-wide text-muted">{CANDIDATE_STAGE_LABELS[stage]}<span className="tabular-nums">{list.length}</span></h3>
                      <ul className="space-y-2">
                        {list.map((c) => (
                          <li key={c.id}>
                            <Link to={`/recruitment/candidates/${c.id}`} className="block rounded-[var(--radius-control)] border border-line bg-surface p-2.5 text-sm hover:border-line-strong">
                              <span className="font-medium">{c.fullName}</span>
                              <span className="block truncate text-xs text-muted">{c.currentCompany ?? CANDIDATE_SOURCE_LABELS[c.source as keyof typeof CANDIDATE_SOURCE_LABELS] ?? c.source}</span>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </section>
                  );
                })}
              </div>
            )}
            {closedOut.length > 0 && (
              <div className="border-t border-line px-5 py-3 text-sm">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">Not progressing</p>
                <ul className="mt-2 flex flex-wrap gap-2">{closedOut.map((c) => <li key={c.id}><Link to={`/recruitment/candidates/${c.id}`} className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-xs hover:bg-surface-2">{c.fullName} <StageBadge stage={c.stage} /></Link></li>)}</ul>
              </div>
            )}
          </Card>
        </div>
      )}
      {adding && <CandidateDialog requisitionId={id} onClose={() => setAdding(false)} />}
      {editing && r && <RequisitionDialog initial={r} onClose={() => setEditing(false)} />}
    </>
  );
}

// ---------------------------------------------------------------- Candidate detail
function StageDialog({ c, onClose }: { c: CandidateDetail; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState<{ stage: CandidateStage; note: string }>({ stage: c.stage === 'APPLIED' ? 'SCREENING' : c.stage, note: '' });
  const m = useSubmit(() => api(`/api/recruitment/candidates/${c.id}/stage`, { method: 'POST', body: v }), () => {
    toast('success', `Moved to ${CANDIDATE_STAGE_LABELS[v.stage as CandidateStage]}`);
    void qc.invalidateQueries({ queryKey: ['candidate', c.id] }); void qc.invalidateQueries({ queryKey: ['requisition', c.requisitionId] }); onClose();
  });
  return (
    <Dialog open onClose={onClose} title="Change stage" description={c.fullName}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant={v.stage === 'REJECTED' ? 'danger' : 'primary'} type="submit" form="stage-form" loading={m.isPending}>Save</Button></>}>
      <form id="stage-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        <Field label="New stage" required>{(p) => (
          <Select {...p} value={v.stage} onChange={(e) => setV({ ...v, stage: e.target.value as CandidateStage })}>
            {(['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN'] as const).map((s) => <option key={s} value={s}>{CANDIDATE_STAGE_LABELS[s]}</option>)}
          </Select>)}</Field>
        <Field label={v.stage === 'REJECTED' ? 'Reason (required)' : 'Note'} required={v.stage === 'REJECTED'} error={m.errors.note}
          hint={v.stage === 'REJECTED' ? 'Give a job-related reason. It is kept in the candidate history.' : undefined}>{(p) => <Textarea {...p} rows={3} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

function ScheduleDialog({ c, onClose }: { c: CandidateDetail; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const people = useQuery({ queryKey: ['interviewers'], queryFn: () => api<{ id: string; name: string; role: string }[]>('/api/recruitment/interviewers') });
  const [v, setV] = useState({ roundName: '', when: '', durationMinutes: '45', mode: 'VIDEO', interviewerUserId: '' });
  const m = useSubmit(() => api(`/api/recruitment/candidates/${c.id}/interviews`, { method: 'POST', body: {
    roundName: v.roundName, scheduledAt: localInputToIso(v.when), durationMinutes: Number(v.durationMinutes), mode: v.mode, interviewerUserId: v.interviewerUserId,
  } }), () => { toast('success', 'Interview scheduled; the interviewer was notified in PeopleOS'); void qc.invalidateQueries({ queryKey: ['candidate', c.id] }); onClose(); });
  return (
    <Dialog open onClose={onClose} title="Schedule interview" description={c.fullName}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="iv-form" loading={m.isPending}>Schedule</Button></>}>
      <form id="iv-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <Field label="Round" required error={m.errors.roundName} className="sm:col-span-2">{(p) => <Input {...p} placeholder="e.g. Technical round" value={v.roundName} onChange={(e) => setV({ ...v, roundName: e.target.value })} />}</Field>
        <Field label="Date and time" required error={m.errors.scheduledAt}>{(p) => <Input {...p} type="datetime-local" value={v.when} onChange={(e) => setV({ ...v, when: e.target.value })} />}</Field>
        <Field label="Duration (minutes)" error={m.errors.durationMinutes}>{(p) => <Input {...p} type="number" min={10} max={480} value={v.durationMinutes} onChange={(e) => setV({ ...v, durationMinutes: e.target.value })} />}</Field>
        <Field label="Mode">{(p) => (
          <Select {...p} value={v.mode} onChange={(e) => setV({ ...v, mode: e.target.value })}>
            <option value="VIDEO">Video</option><option value="IN_PERSON">In person</option><option value="PHONE">Phone</option>
          </Select>)}</Field>
        <Field label="Interviewer" required error={m.errors.interviewerUserId}>{(p) => (
          <Select {...p} value={v.interviewerUserId} onChange={(e) => setV({ ...v, interviewerUserId: e.target.value })}>
            <option value="">Choose…</option>{people.data?.map((u) => <option key={u.id} value={u.id}>{u.name} ({humanize(u.role.toLowerCase())})</option>)}
          </Select>)}</Field>
      </form>
    </Dialog>
  );
}

function OfferDialog({ c, onClose }: { c: CandidateDetail; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { designations } = useOrgLookups();
  const [v, setV] = useState({ annualCtc: '', joiningDate: '', designationId: '', notes: '' });
  const m = useSubmit(() => api(`/api/recruitment/candidates/${c.id}/offers`, { method: 'POST', body: v }), () => {
    toast('success', 'Offer drafted. Another person must approve it.'); void qc.invalidateQueries({ queryKey: ['candidate', c.id] }); onClose();
  });
  return (
    <Dialog open onClose={onClose} title="Draft offer" description={c.fullName}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="offer-form" loading={m.isPending}>Save draft</Button></>}>
      <form id="offer-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <Field label="Annual CTC (₹)" required error={m.errors.annualCtc} hint="Decided by the hiring team, not by PeopleOS">{(p) => <Input {...p} inputMode="decimal" value={v.annualCtc} onChange={(e) => setV({ ...v, annualCtc: e.target.value })} />}</Field>
        <Field label="Joining date" required error={m.errors.joiningDate}>{(p) => <Input {...p} type="date" value={v.joiningDate} onChange={(e) => setV({ ...v, joiningDate: e.target.value })} />}</Field>
        <Field label="Designation" className="sm:col-span-2">{(p) => (
          <Select {...p} value={v.designationId} onChange={(e) => setV({ ...v, designationId: e.target.value })}>
            <option value="">Same as requisition</option>{designations.filter((d) => d.isActive).map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
          </Select>)}</Field>
        <Field label="Notes" className="sm:col-span-2">{(p) => <Textarea {...p} rows={3} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field>
        <p className="text-xs text-muted sm:col-span-2">PeopleOS does not send offer letters. Record the candidate's response here once you have it.</p>
      </form>
    </Dialog>
  );
}

function HireDialog({ c, onClose }: { c: CandidateDetail; onClose: () => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const { departments, branches, designations } = useOrgLookups();
  const offer = c.offers.find((o) => o.status === 'ACCEPTED');
  const templates = useQuery({ queryKey: ['checklist-templates'], queryFn: () => api<ChecklistTemplate[]>('/api/lifecycle/templates') });
  const [manager, setManager] = useState<{ id: string; label: string } | null>(null);
  const [v, setV] = useState({ employeeCode: '', departmentId: '', branchId: '', designationId: offer?.designationId ?? '', dateOfJoining: offer?.joiningDate ?? '', workEmail: '', onboardingTemplateId: '' });
  const m = useSubmit(() => api<{ employeeId: string }>(`/api/recruitment/candidates/${c.id}/hire`, { method: 'POST', body: { ...v, managerId: manager?.id ?? null } }), (r) => {
    toast('success', 'Employee record created'); navigate(`/employees/${r.employeeId}`);
  });
  const onboarding = templates.data?.filter((t) => t.kind === 'ONBOARDING' && t.isActive) ?? [];
  return (
    <Dialog open onClose={onClose} title={`Hire ${c.fullName}`} description="Creates an employee record on probation." size="lg"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="hire-form" loading={m.isPending}>Create employee</Button></>}>
      <form id="hire-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <Field label="Employee ID" required error={m.errors.employeeCode}>{(p) => <Input {...p} value={v.employeeCode} onChange={(e) => setV({ ...v, employeeCode: e.target.value })} />}</Field>
        <Field label="Date of joining" required error={m.errors.dateOfJoining}>{(p) => <Input {...p} type="date" value={v.dateOfJoining} onChange={(e) => setV({ ...v, dateOfJoining: e.target.value })} />}</Field>
        <Field label="Department" required error={m.errors.departmentId}>{(p) => (
          <Select {...p} value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}>
            <option value="">Choose…</option>{departments.filter((d) => d.isActive).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>)}</Field>
        <Field label="Designation">{(p) => (
          <Select {...p} value={v.designationId} onChange={(e) => setV({ ...v, designationId: e.target.value })}>
            <option value="">—</option>{designations.filter((d) => d.isActive).map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
          </Select>)}</Field>
        <Field label="Location">{(p) => (
          <Select {...p} value={v.branchId} onChange={(e) => setV({ ...v, branchId: e.target.value })}>
            <option value="">Same as requisition</option>{branches.filter((b) => b.isActive).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>)}</Field>
        <Field label="Work email" error={m.errors.workEmail}>{(p) => <Input {...p} type="email" value={v.workEmail} onChange={(e) => setV({ ...v, workEmail: e.target.value })} />}</Field>
        <Field label="Reporting manager" error={m.errors.managerId}>{(p) => <EmployeePicker id={p.id} value={manager} onChange={setManager} />}</Field>
        <Field label="Onboarding checklist">{(p) => (
          <Select {...p} value={v.onboardingTemplateId} onChange={(e) => setV({ ...v, onboardingTemplateId: e.target.value })}>
            <option value="">None</option>{onboarding.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>)}</Field>
        {offer && <p className="text-xs text-muted sm:col-span-2">The accepted offer was {formatPaise(offer.annualCtc, { whole: true })} a year. Pay is not copied automatically: payroll enters it as a compensation revision.</p>}
      </form>
    </Dialog>
  );
}

export function CandidatePage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<'stage' | 'schedule' | 'offer' | 'hire' | null>(null);
  const { data: c, isPending, error } = useQuery({ queryKey: ['candidate', id], queryFn: () => api<CandidateDetail>(`/api/recruitment/candidates/${id}`) });
  const offerAct = useSubmit((p: { offerId: string; action: string }) => api(`/api/recruitment/offers/${p.offerId}/action`, { method: 'POST', body: { action: p.action } }), (_r, p) => {
    toast('success', { approve: 'Offer approved', accept: 'Acceptance recorded', decline: 'Decline recorded', withdraw: 'Offer withdrawn' }[p.action]!);
    void qc.invalidateQueries({ queryKey: ['candidate', id] });
  });
  const cancelIv = useSubmit((ivId: string) => api(`/api/recruitment/interviews/${ivId}/cancel`, { method: 'POST' }), () => { toast('success', 'Interview cancelled'); void qc.invalidateQueries({ queryKey: ['candidate', id] }); });
  const { me } = useAuth();
  const manage = can('recruitment.manage');
  const live = c && !['HIRED', 'REJECTED', 'WITHDRAWN'].includes(c.stage);
  const accepted = c?.offers.some((o) => o.status === 'ACCEPTED');
  const liveOffer = c?.offers.some((o) => ['DRAFT', 'APPROVED', 'ACCEPTED'].includes(o.status));
  return (
    <>
      <PageHeader title={c?.fullName ?? 'Candidate'}
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Recruitment', to: '/recruitment' }, ...(c ? [{ label: c.requisitionTitle, to: `/recruitment/requisitions/${c.requisitionId}` }] : []), { label: c?.fullName ?? '…' }]}
        actions={c && manage && (
          <div className="flex flex-wrap gap-2">
            {c.stage !== 'HIRED' && <Button size="sm" onClick={() => setDialog('stage')}>Change stage</Button>}
            {live && <Button size="sm" icon={<CalendarClock className="size-4" />} onClick={() => setDialog('schedule')}>Schedule interview</Button>}
            {c.stage === 'OFFER' && !liveOffer && <Button size="sm" icon={<Send className="size-4" />} onClick={() => setDialog('offer')}>Draft offer</Button>}
            {c.stage === 'OFFER' && accepted && can('employee.create') && <Button size="sm" variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setDialog('hire')}>Hire</Button>}
          </div>
        )} />
      {error ? <Alert>{errText(error)}</Alert> : isPending || !c ? <Skeleton className="h-64" /> : (
        <div className="grid gap-5 lg:grid-cols-3">
          <div className="space-y-5 lg:col-span-2">
            <Card>
              <div className="grid gap-4 p-5 sm:grid-cols-3">
                <div><p className="text-xs text-muted">Stage</p><div className="mt-1"><StageBadge stage={c.stage} /></div></div>
                <div><p className="text-xs text-muted">Email</p><p className="mt-1 break-all text-sm">{c.email ?? '—'}</p></div>
                <div><p className="text-xs text-muted">Phone</p><p className="mt-1 text-sm">{c.phone ?? '—'}</p></div>
                <div><p className="text-xs text-muted">Source</p><p className="mt-1 text-sm">{CANDIDATE_SOURCE_LABELS[c.source as keyof typeof CANDIDATE_SOURCE_LABELS] ?? c.source}</p></div>
                <div><p className="text-xs text-muted">Current company</p><p className="mt-1 text-sm">{c.currentCompany ?? '—'}</p></div>
                <div><p className="text-xs text-muted">Experience</p><p className="mt-1 text-sm">{c.experienceMonths != null ? `${Math.floor(c.experienceMonths / 12)} y ${c.experienceMonths % 12} m` : '—'}</p></div>
                {c.rejectionReason && <div className="sm:col-span-3"><Alert tone="info" title="Reason recorded">{c.rejectionReason}</Alert></div>}
                {c.notes && <p className="whitespace-pre-wrap text-sm text-muted sm:col-span-3">{c.notes}</p>}
                {c.hiredEmployeeId && <div className="sm:col-span-3"><Link to={`/employees/${c.hiredEmployeeId}`} className="text-sm font-medium underline underline-offset-2">Open employee record</Link></div>}
              </div>
            </Card>
            <Card>
              <CardHeader title="Interviews" />
              {!c.interviews.length ? <p className="px-5 pb-5 text-sm text-muted">No interviews scheduled.</p> : (
                <ul className="divide-y divide-line">
                  {c.interviews.map((i) => (
                    <li key={i.id} className="px-5 py-4 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p><span className="font-medium">{i.roundName}</span> <span className="text-muted">with {i.interviewerName ?? '—'} · {formatDateTime(i.scheduledAt)}</span></p>
                        <div className="flex items-center gap-2">
                          {i.status === 'COMPLETED' ? <Badge tone="success">{i.rating}/5 · {RECOMMENDATION_LABELS[i.recommendation!]}</Badge> : i.status === 'CANCELLED' ? <Badge>Cancelled</Badge> : <Badge tone="warning">Awaiting feedback</Badge>}
                          {i.status === 'SCHEDULED' && manage && <Button size="sm" variant="ghost" loading={cancelIv.isPending && cancelIv.variables === i.id} onClick={() => cancelIv.mutate(i.id)}>Cancel</Button>}
                          {i.status === 'SCHEDULED' && i.interviewerUserId === me?.user.id && <Link to="/recruitment?tab=interviews" className="text-sm underline underline-offset-2">Give feedback</Link>}
                        </div>
                      </div>
                      {i.feedback && <p className="mt-2 whitespace-pre-wrap text-muted">{i.feedback}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card>
              <CardHeader title="Offers" description="Drafted by one person, approved by another." />
              {offerAct.error && <div className="px-5"><Alert>{offerAct.error}</Alert></div>}
              {!c.offers.length ? <p className="px-5 pb-5 text-sm text-muted">{c.stage === 'OFFER' ? 'No offer drafted yet.' : 'Offers can be drafted at the Offer stage.'}</p> : (
                <ul className="divide-y divide-line">
                  {c.offers.map((o) => (
                    <li key={o.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm">
                      <div>
                        <p className="font-medium tabular-nums">{formatPaise(o.annualCtc, { whole: true })} a year · joining {formatDate(o.joiningDate)}</p>
                        <p className="text-xs text-muted">{o.designationTitle ?? 'Designation per requisition'} · drafted by {o.createdBy ?? '—'}{o.approvedBy ? ` · approved by ${o.approvedBy}` : ''}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={{ DRAFT: 'neutral', APPROVED: 'info', ACCEPTED: 'success', DECLINED: 'danger', WITHDRAWN: 'neutral' }[o.status] as 'neutral'}>{humanize(o.status.toLowerCase())}</Badge>
                        {manage && o.status === 'DRAFT' && (o.createdByUserId === me?.user.id ? <span className="text-xs text-muted">Needs another approver</span>
                          : <Button size="sm" variant="primary" icon={<Check className="size-4" />} loading={offerAct.isPending} onClick={() => offerAct.mutate({ offerId: o.id, action: 'approve' })}>Approve</Button>)}
                        {manage && o.status === 'APPROVED' && <>
                          <Button size="sm" onClick={() => offerAct.mutate({ offerId: o.id, action: 'accept' })}>Candidate accepted</Button>
                          <Button size="sm" onClick={() => offerAct.mutate({ offerId: o.id, action: 'decline' })}>Candidate declined</Button>
                        </>}
                        {manage && ['DRAFT', 'APPROVED'].includes(o.status) && <Button size="sm" variant="ghost" onClick={() => offerAct.mutate({ offerId: o.id, action: 'withdraw' })}>Withdraw</Button>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
          <Card>
            <CardHeader title="History" />
            <ol className="space-y-4 px-5 pb-5">
              {c.history.map((h) => (
                <li key={h.id} className="border-l-2 border-line pl-3 text-sm">
                  <p className="font-medium">{h.fromStage ? `${CANDIDATE_STAGE_LABELS[h.fromStage as CandidateStage]} → ` : ''}{CANDIDATE_STAGE_LABELS[h.toStage as CandidateStage]}</p>
                  <p className="text-xs text-muted">{h.by ?? '—'} · {formatDateTime(h.at)}</p>
                  {h.note && <p className="mt-1 text-muted">{h.note}</p>}
                </li>
              ))}
            </ol>
          </Card>
        </div>
      )}
      {c && dialog === 'stage' && <StageDialog c={c} onClose={() => setDialog(null)} />}
      {c && dialog === 'schedule' && <ScheduleDialog c={c} onClose={() => setDialog(null)} />}
      {c && dialog === 'offer' && <OfferDialog c={c} onClose={() => setDialog(null)} />}
      {c && dialog === 'hire' && <HireDialog c={c} onClose={() => setDialog(null)} />}
    </>
  );
}
