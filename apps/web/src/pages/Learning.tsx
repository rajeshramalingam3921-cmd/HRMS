import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Award, BookOpenCheck, ExternalLink, GraduationCap, Paperclip, Pencil, Plus, Sparkles, Trash2, UserPlus, X } from 'lucide-react';
import {
  COURSE_CATEGORIES, COURSE_CATEGORY_LABELS, COURSE_DELIVERIES, COURSE_DELIVERY_LABELS, ENROLLMENT_STATUS_LABELS, SKILL_LEVEL_LABELS,
  type Certification, type Course, type Enrollment, type MySkill, type Skill, type SkillMatrix,
} from '@peopleos/shared';
import { api, downloadFile, uploadFile } from '../lib/api';
import { FilePicker, fileSize, scanLabel } from './Documents';
import { LearningAutomation } from './LearningAutomation';
import { useAuth } from '../lib/auth';
import { errText, useSubmit } from '../lib/forms';
import { formatDate } from '../lib/format';
import { EmployeePicker } from '../components/EmployeePicker';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { ConfirmDialog, Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { TabPanel, Tabs, useUrlTab, type TabDef } from '../components/ui/Tabs';
import { useToast } from '../components/ui/Toast';

const catLabel = (c: string) => COURSE_CATEGORY_LABELS[c as keyof typeof COURSE_CATEGORY_LABELS] ?? c;
const delLabel = (d: string) => COURSE_DELIVERY_LABELS[d as keyof typeof COURSE_DELIVERY_LABELS] ?? d;

function useInvalidate() {
  const qc = useQueryClient();
  return () => { for (const k of ['learning-courses', 'learning-enrollments', 'learning-certs', 'learning-skills', 'my-skills', 'skill-matrix']) void qc.invalidateQueries({ queryKey: [k] }); };
}

function StatusBadge({ e }: { e: Pick<Enrollment, 'status' | 'overdue' | 'confirmedAt'> }) {
  if (e.overdue) return <Badge tone="danger">Overdue</Badge>;
  if (e.status === 'COMPLETED') return <Badge tone="success">{e.confirmedAt ? 'Completed · confirmed' : 'Completed · self-reported'}</Badge>;
  if (e.status === 'IN_PROGRESS') return <Badge tone="info">In progress</Badge>;
  if (e.status === 'CANCELLED') return <Badge>Cancelled</Badge>;
  return <Badge tone="warning">{ENROLLMENT_STATUS_LABELS[e.status]}</Badge>;
}

// ---------------------------------------------------------------- Enrollment actions
function EnrollmentActions({ e, team }: { e: Enrollment; team?: boolean }) {
  const toast = useToast();
  const invalidate = useInvalidate();
  const [completing, setCompleting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [note, setNote] = useState('');
  const act = useSubmit((body: { action: string; note?: string }) => api(`/api/learning/enrollments/${e.id}`, { method: 'PATCH', body }), (_r, b) => {
    toast('success', { start: 'Marked as started', complete: 'Completion recorded', confirm: 'Completion confirmed', cancel: 'Enrollment cancelled' }[b.action] ?? 'Saved');
    setCompleting(false); setCancelling(false); setNote(''); invalidate();
  });
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {e.canProgress && e.status === 'ASSIGNED' && !team && <Button size="sm" onClick={() => act.mutate({ action: 'start' })} loading={act.isPending}>Start</Button>}
      {e.canProgress && <Button size="sm" variant={team ? 'secondary' : 'primary'} onClick={() => setCompleting(true)}>{team ? 'Record completion' : 'Mark complete'}</Button>}
      {e.canConfirm && <Button size="sm" variant="primary" onClick={() => act.mutate({ action: 'confirm' })} loading={act.isPending}>Confirm completion</Button>}
      {e.canCancel && <Button size="sm" variant="ghost" onClick={() => setCancelling(true)}>{team ? 'Withdraw' : 'Drop'}</Button>}
      {act.error && !completing && !cancelling && <p className="w-full text-right text-xs text-danger" role="alert">{act.error}</p>}
      {completing && (
        <Dialog open onClose={() => setCompleting(false)} title={team ? `Record completion for ${e.employeeName}` : 'Mark course complete'}
          description={team ? 'Someone other than you will need to confirm it.' : 'Your manager or HR can confirm the completion.'}
          footer={<><Button onClick={() => setCompleting(false)}>Cancel</Button><Button variant="primary" loading={act.isPending} onClick={() => act.mutate({ action: 'complete', note })}>Save</Button></>}>
          {act.error && <div className="mb-3"><Alert>{act.error}</Alert></div>}
          <p className="mb-3 text-sm font-medium">{e.courseTitle}</p>
          <Field label="Note (optional)" hint="For example the session date or certificate number.">{(p) => <Textarea {...p} rows={3} maxLength={1000} value={note} onChange={(x) => setNote(x.target.value)} />}</Field>
        </Dialog>
      )}
      <ConfirmDialog open={cancelling} onCancel={() => setCancelling(false)} onConfirm={() => act.mutate({ action: 'cancel' })} loading={act.isPending} danger
        title={team ? 'Withdraw this assignment?' : 'Drop this course?'} confirmLabel={team ? 'Withdraw' : 'Drop course'}
        message={<>{e.courseTitle}{team ? ` — ${e.employeeName} will be notified in PeopleOS.` : '. You can enroll again later.'}{act.error && <span className="mt-2 block text-danger">{act.error}</span>}</>} />
    </div>
  );
}

// ---------------------------------------------------------------- My learning
function MyLearning() {
  const toast = useToast();
  const invalidate = useInvalidate();
  const enr = useQuery({ queryKey: ['learning-enrollments', 'mine'], queryFn: () => api<Enrollment[]>('/api/learning/enrollments') });
  const courses = useQuery({ queryKey: ['learning-courses'], queryFn: () => api<Course[]>('/api/learning/courses') });
  const enroll = useSubmit((id: string) => api(`/api/learning/courses/${id}/enroll`, { method: 'POST' }), () => { toast('success', 'Enrolled'); invalidate(); });
  const live = enr.data?.filter((e) => e.status === 'ASSIGNED' || e.status === 'IN_PROGRESS') ?? [];
  const done = enr.data?.filter((e) => e.status === 'COMPLETED') ?? [];
  const available = courses.data?.filter((c) => c.status === 'ACTIVE' && !(c.myEnrollment && ['ASSIGNED', 'IN_PROGRESS'].includes(c.myEnrollment.status))) ?? [];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Card>
        <CardHeader title="My courses" description="Courses assigned to you or that you enrolled in." />
        {enr.error ? <div className="p-5"><Alert>{errText(enr.error)}</Alert></div> : enr.isPending ? <div className="p-5"><Skeleton className="h-24" /></div>
          : !live.length ? <EmptyState icon={GraduationCap} title="Nothing to do right now" description="Assigned courses appear here. You can also enroll in a course from the catalog below." /> : (
            <ul className="divide-y divide-line">
              {live.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                  <div className="min-w-0">
                    <p className="font-medium">{e.courseTitle} {e.isMandatory && <Badge tone="warning">Mandatory</Badge>}</p>
                    <p className="text-xs text-muted">{catLabel(e.category)} · {assignedLabel(e)}{e.dueDate ? ` · due ${formatDate(e.dueDate)}` : ''}</p>
                    {e.url && <a href={e.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs font-medium underline underline-offset-2">Open course<ExternalLink className="size-3" aria-hidden /></a>}
                  </div>
                  <div className="flex items-center gap-3"><StatusBadge e={e} /><EnrollmentActions e={e} /></div>
                </li>
              ))}
            </ul>
          )}
      </Card>
      <Card>
        <CardHeader title="Course catalog" description="Enroll in any active course." />
        {enroll.error && <div className="px-5 pb-3"><Alert>{enroll.error}</Alert></div>}
        {courses.error ? <div className="p-5"><Alert>{errText(courses.error)}</Alert></div> : courses.isPending ? <div className="p-5"><Skeleton className="h-24" /></div>
          : !available.length ? <EmptyState icon={BookOpenCheck} title="No other courses available" description="HR adds courses to the catalog." /> : (
            <ul className="grid border-t border-line sm:grid-cols-2">
              {available.map((c) => (
                <li key={c.id} className="flex flex-col gap-2 border-b border-line p-5 last:border-b-0 sm:odd:border-r sm:[&:nth-last-child(2):nth-child(odd)]:border-b-0">
                  <div className="flex items-start justify-between gap-2"><p className="font-medium">{c.title}</p>{c.isMandatory && <Badge tone="warning">Mandatory</Badge>}</div>
                  <p className="text-xs text-muted">{catLabel(c.category)} · {delLabel(c.delivery)}{c.durationHours ? ` · ${c.durationHours} h` : ''}{c.provider ? ` · ${c.provider}` : ''}</p>
                  {c.description && <p className="line-clamp-3 text-sm text-muted">{c.description}</p>}
                  <div className="mt-auto flex items-center justify-between pt-2">
                    <span className="text-xs text-muted">{c.myEnrollment?.status === 'COMPLETED' ? `Completed ${formatDate(c.myEnrollment.completedAt)}` : ''}</span>
                    <Button size="sm" onClick={() => enroll.mutate(c.id)} loading={enroll.isPending && enroll.variables === c.id}>{c.myEnrollment?.status === 'COMPLETED' ? 'Take again' : 'Enroll'}</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
      </Card>
      {done.length > 0 && (
        <Card>
          <CardHeader title="Completed" />
          <Table caption="Completed courses">
            <thead><tr><Th>Course</Th><Th>Completed</Th><Th>Status</Th><Th>Valid until</Th></tr></thead>
            <tbody>{done.map((e) => <tr key={e.id}><Td>{e.courseTitle}</Td><Td>{formatDate(e.completedAt)}</Td><Td><StatusBadge e={e} /></Td><Td>{e.validUntil ? formatDate(e.validUntil) : '—'}</Td></tr>)}</tbody>
          </Table>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Certifications
function CertDialog({ cert, onClose }: { cert?: Certification; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidate();
  const [v, setV] = useState({ name: cert?.name ?? '', issuer: cert?.issuer ?? '', credentialId: cert?.credentialId ?? '', issuedOn: cert?.issuedOn ?? '', expiresOn: cert?.expiresOn ?? '' });
  const m = useSubmit(() => api(cert ? `/api/learning/certifications/${cert.id}` : '/api/learning/certifications', { method: cert ? 'PUT' : 'POST', body: v }), () => {
    toast('success', cert ? 'Certification updated and sent for verification' : 'Certification added and sent to HR for verification'); invalidate(); onClose();
  });
  return (
    <Dialog open onClose={onClose} title={cert ? 'Edit certification' : 'Add certification'} description="HR verifies certifications after checking the certificate with you."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="cert-form" loading={m.isPending}>Save</Button></>}>
      <form id="cert-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <Field label="Certification" required error={m.errors.name} className="sm:col-span-2">{(p) => <Input {...p} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
        <Field label="Issuer" required error={m.errors.issuer}>{(p) => <Input {...p} value={v.issuer} onChange={(e) => setV({ ...v, issuer: e.target.value })} />}</Field>
        <Field label="Credential ID" error={m.errors.credentialId}>{(p) => <Input {...p} value={v.credentialId} onChange={(e) => setV({ ...v, credentialId: e.target.value })} />}</Field>
        <Field label="Issued on" required error={m.errors.issuedOn}>{(p) => <Input {...p} type="date" value={v.issuedOn} onChange={(e) => setV({ ...v, issuedOn: e.target.value })} />}</Field>
        <Field label="Expires on" error={m.errors.expiresOn} hint="Leave empty if it does not expire.">{(p) => <Input {...p} type="date" value={v.expiresOn} onChange={(e) => setV({ ...v, expiresOn: e.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

function ExpiryBadge({ c }: { c: Certification }) {
  if (c.expiry === 'EXPIRED') return <Badge tone="danger">Expired {formatDate(c.expiresOn)}</Badge>;
  if (c.expiry === 'EXPIRING') return <Badge tone="warning">Expires {formatDate(c.expiresOn)}</Badge>;
  if (c.expiry === 'VALID') return <span className="text-xs text-muted">Valid until {formatDate(c.expiresOn)}</span>;
  return <span className="text-xs text-muted">No expiry</span>;
}
function VerifyBadge({ c }: { c: Certification }) {
  if (c.status === 'VERIFIED') return <Badge tone="success">Verified</Badge>;
  if (c.status === 'REJECTED') return <Badge tone="danger">Not verified</Badge>;
  return <Badge tone="warning">Awaiting verification</Badge>;
}

function AttachmentButton({ c }: { c: Certification }) {
  const toast = useToast();
  if (!c.attachment) return null;
  const name = c.attachment.name;
  return <Button size="sm" variant="ghost" icon={<Paperclip className="size-4" />} aria-label={`Download certificate file for ${c.name}`} title={scanLabel(c.attachment.scanStatus)}
    onClick={() => downloadFile(`/api/learning/certifications/${c.id}/attachment`, name).catch((e) => toast('error', errText(e)))}>{fileSize(c.attachment.size)}</Button>;
}

function AttachDialog({ cert, onClose }: { cert: Certification; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidate();
  const [file, setFile] = useState<File | null>(null);
  const m = useSubmit(() => {
    if (!file) throw new Error('Choose a file to upload.');
    return uploadFile(`/api/learning/certifications/${cert.id}/attachment?name=${encodeURIComponent(file.name)}`, file);
  }, () => { toast('success', 'Certificate attached and sent for verification'); invalidate(); onClose(); });
  return (
    <Dialog open onClose={onClose} title={`${cert.attachment ? 'Replace' : 'Attach'} certificate: ${cert.name}`}
      description="Attaching a file sends the certification back to HR for verification."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Upload</Button></>}>
      <div className="space-y-3">{m.error && <Alert>{m.error}</Alert>}<FilePicker file={file} setFile={setFile} maxMb={10} /></div>
    </Dialog>
  );
}

function ReviewDialog({ cert, onClose }: { cert: Certification; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidate();
  const [note, setNote] = useState('');
  const m = useSubmit((decision: 'VERIFIED' | 'REJECTED') => api(`/api/learning/certifications/${cert.id}/review`, { method: 'POST', body: { decision, note } }), (_r, d) => {
    toast('success', d === 'VERIFIED' ? 'Certification verified' : 'Certification marked as not verified'); invalidate(); onClose();
  });
  return (
    <Dialog open onClose={onClose} title={`Review: ${cert.name}`} description="Verify only after you have seen the certificate or checked it with the issuer."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="danger" onClick={() => m.mutate('REJECTED')} loading={m.isPending && m.variables === 'REJECTED'}>Not verified</Button><Button variant="primary" onClick={() => m.mutate('VERIFIED')} loading={m.isPending && m.variables === 'VERIFIED'}>Verify</Button></>}>
      {m.error && <div className="mb-3"><Alert>{m.error}</Alert></div>}
      <dl className="mb-4 grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-xs text-muted">Employee</dt><dd>{cert.employeeName}</dd></div>
        <div><dt className="text-xs text-muted">Issuer</dt><dd>{cert.issuer}</dd></div>
        <div><dt className="text-xs text-muted">Credential ID</dt><dd>{cert.credentialId ?? '—'}</dd></div>
        <div><dt className="text-xs text-muted">Issued / expires</dt><dd>{formatDate(cert.issuedOn)} / {cert.expiresOn ? formatDate(cert.expiresOn) : 'no expiry'}</dd></div>
        <div className="col-span-2"><dt className="text-xs text-muted">Certificate file</dt><dd>{cert.attachment ? <AttachmentButton c={cert} /> : 'None attached — ask the employee for a copy or check with the issuer.'}</dd></div>
      </dl>
      <Field label="Note" error={m.errors.note} hint="Required if it cannot be verified.">{(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
    </Dialog>
  );
}

function Certifications({ view }: { view: 'mine' | 'team' | 'review' }) {
  const [editing, setEditing] = useState<Certification | 'new' | null>(null);
  const [reviewing, setReviewing] = useState<Certification | null>(null);
  const [attaching, setAttaching] = useState<Certification | null>(null);
  const { data, isPending, error } = useQuery({ queryKey: ['learning-certs', view], queryFn: () => api<Certification[]>(`/api/learning/certifications?view=${view}`) });
  const title = view === 'mine' ? 'My certifications' : view === 'team' ? 'Team certifications' : 'Certifications to verify';
  return (
    <Card>
      <CardHeader title={title} description={view === 'review' ? 'Submitted by employees. You cannot verify your own.' : undefined}
        actions={view === 'mine' && <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add certification</Button>} />
      {error ? <div className="p-5"><Alert>{errText(error)}</Alert></div> : (
        <Table caption={title}>
          <thead><tr>{view !== 'mine' && <Th>Employee</Th>}<Th>Certification</Th><Th>Issued</Th><Th>Expiry</Th><Th>Verification</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={view !== 'mine' ? 6 : 5} rows={3} /> : !data.length ? (
              <tr><td colSpan={6}><EmptyState icon={Award} title={view === 'review' ? 'Nothing to verify' : 'No certifications yet'} description={view === 'mine' ? 'Add certifications you hold so HR can verify them.' : ''} /></td></tr>
            ) : data.map((c) => (
              <tr key={c.id}>
                {view !== 'mine' && <Td>{c.employeeName}</Td>}
                <Td><span className="font-medium">{c.name}</span><span className="block text-xs text-muted">{c.issuer}{c.credentialId ? ` · ${c.credentialId}` : ''}</span></Td>
                <Td>{formatDate(c.issuedOn)}</Td>
                <Td><ExpiryBadge c={c} /></Td>
                <Td><VerifyBadge c={c} />{c.status === 'REJECTED' && c.reviewNote && <span className="block text-xs text-muted">{c.reviewNote}</span>}</Td>
                <Td className="text-right"><div className="flex flex-wrap justify-end gap-1">
                  <AttachmentButton c={c} />
                  {c.canReview && <Button size="sm" variant="primary" onClick={() => setReviewing(c)}>Review</Button>}
                  {view === 'mine' && c.canEdit && <Button size="sm" variant="ghost" onClick={() => setAttaching(c)}>{c.attachment ? 'Replace file' : 'Attach file'}</Button>}
                  {view === 'mine' && c.canEdit && <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditing(c)}>Edit</Button>}
                </div></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {editing && <CertDialog cert={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {reviewing && <ReviewDialog cert={reviewing} onClose={() => setReviewing(null)} />}
      {attaching && <AttachDialog cert={attaching} onClose={() => setAttaching(null)} />}
    </Card>
  );
}

// ---------------------------------------------------------------- Skills
function MySkills() {
  const toast = useToast();
  const invalidate = useInvalidate();
  const catalog = useQuery({ queryKey: ['learning-skills'], queryFn: () => api<Skill[]>('/api/learning/skills') });
  const mine = useQuery({ queryKey: ['my-skills'], queryFn: () => api<MySkill[]>('/api/learning/my-skills') });
  const [draft, setDraft] = useState<{ skillId: string; level: number }[] | null>(null);
  const [adding, setAdding] = useState('');
  const rows = draft ?? mine.data?.map((s) => ({ skillId: s.skillId, level: s.level })) ?? [];
  const nameOf = (id: string) => catalog.data?.find((s) => s.id === id)?.name ?? mine.data?.find((s) => s.skillId === id)?.name ?? '';
  const save = useSubmit(() => api('/api/learning/my-skills', { method: 'PUT', body: { skills: rows } }), () => { toast('success', 'Skills saved'); setDraft(null); invalidate(); });
  const options = catalog.data?.filter((s) => s.isActive && !rows.some((r) => r.skillId === s.id)) ?? [];
  if (catalog.error || mine.error) return <Alert>{errText(catalog.error ?? mine.error)}</Alert>;
  return (
    <Card>
      <CardHeader title="My skills" description="Rate yourself honestly. These ratings are self-assessed and shown as such to your manager." />
      {catalog.isPending || mine.isPending ? <div className="p-5"><Skeleton className="h-24" /></div> : (
        <div className="space-y-4 px-5 pb-5">
          {save.error && <Alert>{save.error}</Alert>}
          {!rows.length ? <p className="text-sm text-muted">You have not added any skills yet.</p> : (
            <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line">
              {rows.map((r) => (
                <li key={r.skillId} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                  <span className="flex-1 text-sm font-medium">{nameOf(r.skillId)}</span>
                  <label className="sr-only" htmlFor={`lvl-${r.skillId}`}>Level for {nameOf(r.skillId)}</label>
                  <Select id={`lvl-${r.skillId}`} className="w-36" value={r.level} onChange={(e) => setDraft(rows.map((x) => (x.skillId === r.skillId ? { ...x, level: Number(e.target.value) } : x)))}>
                    {[1, 2, 3, 4].map((l) => <option key={l} value={l}>{SKILL_LEVEL_LABELS[l]}</option>)}
                  </Select>
                  <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setDraft(rows.filter((x) => x.skillId !== r.skillId))} aria-label={`Remove ${nameOf(r.skillId)}`} />
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Add a skill" className="w-64">{(p) => (
              <Select {...p} value={adding} onChange={(e) => setAdding(e.target.value)} disabled={!options.length}>
                <option value="">{options.length ? 'Choose a skill' : 'No more skills in the catalog'}</option>
                {options.map((s) => <option key={s.id} value={s.id}>{s.name}{s.category ? ` (${s.category})` : ''}</option>)}
              </Select>
            )}</Field>
            <Button icon={<Plus className="size-4" />} disabled={!adding} onClick={() => { setDraft([...rows, { skillId: adding, level: 2 }]); setAdding(''); }}>Add</Button>
            <div className="flex-1" />
            {draft && <Button variant="ghost" onClick={() => setDraft(null)}>Discard changes</Button>}
            <Button variant="primary" disabled={!draft} loading={save.isPending} onClick={() => save.mutate()}>Save skills</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function SkillMatrixCard() {
  const { data, isPending, error } = useQuery({ queryKey: ['skill-matrix'], queryFn: () => api<SkillMatrix>('/api/learning/skills/matrix') });
  if (error) return <Alert>{errText(error)}</Alert>;
  return (
    <Card>
      <CardHeader title="Skills matrix" description="Self-assessed levels: 1 Beginner · 2 Working · 3 Advanced · 4 Expert." />
      {isPending ? <div className="p-5"><Skeleton className="h-24" /></div> : !data.skills.length ? <EmptyState icon={Sparkles} title="No skills recorded" description="Skills appear when people in your team rate themselves." /> : (
        <div className="overflow-x-auto">
          <Table caption="Skills matrix">
            <thead><tr><Th>Employee</Th>{data.skills.map((s) => <Th key={s.id} className="text-center">{s.name}</Th>)}</tr></thead>
            <tbody>{data.employees.filter((e) => Object.keys(e.levels).length).map((e) => (
              <tr key={e.id}><Td><span className="font-medium">{e.name}</span><span className="block text-xs text-muted">{e.code}</span></Td>
                {data.skills.map((s) => <Td key={s.id} className="text-center tabular-nums">{e.levels[s.id] ? <span title={SKILL_LEVEL_LABELS[e.levels[s.id]!]}>{e.levels[s.id]}</span> : <span className="text-muted">·</span>}</Td>)}</tr>
            ))}</tbody>
          </Table>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- Team
function AssignDialog({ courses, onClose }: { courses: Course[]; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidate();
  const [courseId, setCourseId] = useState(courses[0]?.id ?? '');
  const [people, setPeople] = useState<{ id: string; label: string }[]>([]);
  const [dueDate, setDueDate] = useState('');
  const m = useSubmit(() => api<{ assigned: number; skipped: number }>(`/api/learning/courses/${courseId}/assign`, { method: 'POST', body: { employeeIds: people.map((p) => p.id), dueDate } }), (r) => {
    toast('success', `Assigned to ${r.assigned} ${r.assigned === 1 ? 'person' : 'people'}${r.skipped ? `; ${r.skipped} already enrolled` : ''}. They are notified in PeopleOS.`);
    invalidate(); onClose();
  });
  return (
    <Dialog open onClose={onClose} title="Assign a course" description="Only people within your scope can be assigned. Notifications are in-app only."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="assign-form" loading={m.isPending} disabled={!people.length || !courseId}>Assign</Button></>}>
      <form id="assign-form" noValidate className="grid gap-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        <Field label="Course" required>{(p) => <Select {...p} value={courseId} onChange={(e) => setCourseId(e.target.value)}>{courses.map((c) => <option key={c.id} value={c.id}>{c.title}{c.isMandatory ? ' (mandatory)' : ''}</option>)}</Select>}</Field>
        <Field label="Add employee" error={m.errors.employeeIds}>{(p) => <EmployeePicker id={p.id} invalid={!!m.errors.employeeIds} value={null} onChange={(v) => { if (v && !people.some((x) => x.id === v.id)) setPeople([...people, v]); }} />}</Field>
        {people.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="Selected employees">
            {people.map((p) => (
              <li key={p.id} className="inline-flex items-center gap-1 rounded-full border border-line-strong py-1 pl-3 pr-1 text-sm">{p.label}
                <button type="button" className="rounded-full p-1 hover:bg-surface-2" aria-label={`Remove ${p.label}`} onClick={() => setPeople(people.filter((x) => x.id !== p.id))}><X className="size-3.5" /></button>
              </li>
            ))}
          </ul>
        )}
        <Field label="Due date" error={m.errors.dueDate}>{(p) => <Input {...p} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />}</Field>
      </form>
    </Dialog>
  );
}

function TeamLearning() {
  const { can } = useAuth();
  const [status, setStatus] = useState<'live' | 'overdue' | 'completed' | 'all'>('live');
  const [assigning, setAssigning] = useState(false);
  const { data, isPending, error } = useQuery({ queryKey: ['learning-enrollments', 'team', status], queryFn: () => api<Enrollment[]>(`/api/learning/enrollments?view=team&status=${status}`) });
  const courses = useQuery({ queryKey: ['learning-courses'], queryFn: () => api<Course[]>('/api/learning/courses'), enabled: can('learning.assign') || can('learning.manage') });
  const canAssign = can('learning.assign') || can('learning.manage');
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Card>
        <CardHeader title="Team training" description="Course enrollments for people in your scope."
          actions={<div className="flex items-end gap-2">
            <Field label="Show" className="w-40">{(p) => <Select {...p} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="live">Open</option><option value="overdue">Overdue</option><option value="completed">Completed</option><option value="all">All</option>
            </Select>}</Field>
            {canAssign && <Button variant="primary" icon={<UserPlus className="size-4" />} disabled={!courses.data?.some((c) => c.status === 'ACTIVE')} onClick={() => setAssigning(true)}>Assign course</Button>}
          </div>} />
        {error ? <div className="p-5"><Alert>{errText(error)}</Alert></div> : (
          <Table caption="Team training">
            <thead><tr><Th>Employee</Th><Th>Course</Th><Th>Due</Th><Th>Status</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
            <tbody>
              {isPending ? <SkeletonRows cols={5} rows={4} /> : !data.length ? (
                <tr><td colSpan={5}><EmptyState icon={GraduationCap} title="No enrollments" description="Nothing matches this filter." /></td></tr>
              ) : data.map((e) => (
                <tr key={e.id}>
                  <Td><span className="font-medium">{e.employeeName}</span><span className="block text-xs text-muted">{e.employeeCode}</span></Td>
                  <Td>{e.courseTitle}{e.isMandatory && <span className="ml-2"><Badge tone="warning">Mandatory</Badge></span>}<span className="block text-xs text-muted">{assignedLabel(e)}</span></Td>
                  <Td>{e.dueDate ? formatDate(e.dueDate) : '—'}</Td>
                  <Td><StatusBadge e={e} />{e.completionNote && <span className="block max-w-56 truncate text-xs text-muted" title={e.completionNote}>{e.completionNote}</span>}</Td>
                  <Td className="text-right"><EnrollmentActions e={e} team /></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <Certifications view="team" />
      <SkillMatrixCard />
      {assigning && courses.data && <AssignDialog courses={courses.data.filter((c) => c.status === 'ACTIVE')} onClose={() => setAssigning(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------- Catalog (HR)
const emptyCourse = { title: '', description: '', category: 'OTHER', delivery: 'ONLINE', provider: '', url: '', durationHours: '', isMandatory: false, validityMonths: '', autoRecertify: false, recertLeadDays: '30' };

const assignedLabel = (e: Pick<Enrollment, 'source' | 'autoReason' | 'assignedByName'>) =>
  e.source === 'SELF' ? 'Self-enrolled' : e.autoReason === 'RECERTIFICATION' ? 'Recertification (automatic)'
    : e.autoReason === 'RULE' ? 'Assigned by rule' : `Assigned${e.assignedByName ? ` by ${e.assignedByName}` : ''}`;

function CourseDialog({ course, onClose }: { course?: Course; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidate();
  const [v, setV] = useState(course ? {
    title: course.title, description: course.description ?? '', category: course.category, delivery: course.delivery, provider: course.provider ?? '', url: course.url ?? '',
    durationHours: course.durationHours?.toString() ?? '', isMandatory: course.isMandatory, validityMonths: course.validityMonths?.toString() ?? '',
    autoRecertify: course.autoRecertify, recertLeadDays: String(course.recertLeadDays),
  } : emptyCourse);
  const body = () => ({ ...v, durationHours: v.durationHours ? Number(v.durationHours) : null, validityMonths: v.validityMonths ? Number(v.validityMonths) : null,
    autoRecertify: v.autoRecertify && !!v.validityMonths, recertLeadDays: Number(v.recertLeadDays || 0) });
  const m = useSubmit(() => api(course ? `/api/learning/courses/${course.id}` : '/api/learning/courses', { method: course ? 'PATCH' : 'POST', body: body() }), () => {
    toast('success', course ? 'Course updated' : 'Course added to the catalog'); invalidate(); onClose();
  });
  return (
    <Dialog open onClose={onClose} title={course ? 'Edit course' : 'New course'} size="lg"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="course-form" loading={m.isPending}>Save</Button></>}>
      <form id="course-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <Field label="Title" required error={m.errors.title} className="sm:col-span-2">{(p) => <Input {...p} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}</Field>
        <Field label="Category">{(p) => <Select {...p} value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{COURSE_CATEGORIES.map((c) => <option key={c} value={c}>{COURSE_CATEGORY_LABELS[c]}</option>)}</Select>}</Field>
        <Field label="Delivery">{(p) => <Select {...p} value={v.delivery} onChange={(e) => setV({ ...v, delivery: e.target.value })}>{COURSE_DELIVERIES.map((c) => <option key={c} value={c}>{COURSE_DELIVERY_LABELS[c]}</option>)}</Select>}</Field>
        <Field label="Provider" error={m.errors.provider}>{(p) => <Input {...p} value={v.provider} onChange={(e) => setV({ ...v, provider: e.target.value })} />}</Field>
        <Field label="Course link" error={m.errors.url} hint="https:// link to the course, if any">{(p) => <Input {...p} type="url" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} />}</Field>
        <Field label="Duration (hours)" error={m.errors.durationHours}>{(p) => <Input {...p} type="number" min="0" step="0.5" value={v.durationHours} onChange={(e) => setV({ ...v, durationHours: e.target.value })} />}</Field>
        <Field label="Valid for (months)" error={m.errors.validityMonths} hint="For courses that must be repeated">{(p) => <Input {...p} type="number" min="1" max="120" value={v.validityMonths} onChange={(e) => setV({ ...v, validityMonths: e.target.value })} />}</Field>
        <Field label="Description" error={m.errors.description} className="sm:col-span-2">{(p) => <Textarea {...p} rows={4} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}</Field>
        <div className="sm:col-span-2"><Checkbox label="Mandatory course" checked={v.isMandatory} onChange={(e) => setV({ ...v, isMandatory: e.target.checked })} /></div>
        {v.validityMonths && (
          <fieldset className="grid gap-3 rounded-[var(--radius-control)] border border-line p-3 sm:col-span-2 sm:grid-cols-[1fr_12rem] sm:items-end">
            <legend className="px-1 text-sm font-medium">Recertification</legend>
            <div><Checkbox label="Re-assign automatically before a completion expires" checked={v.autoRecertify} onChange={(e) => setV({ ...v, autoRecertify: e.target.checked })} />
              <p className="mt-1 text-xs text-muted">The daily learning job assigns the course again, due on the expiry date. Cancelled re-assignments are not re-created.</p></div>
            {v.autoRecertify && <Field label="Days before expiry" error={m.errors.recertLeadDays}>{(p) => <Input {...p} type="number" min="0" max="180" value={v.recertLeadDays} onChange={(e) => setV({ ...v, recertLeadDays: e.target.value })} />}</Field>}
          </fieldset>
        )}
      </form>
    </Dialog>
  );
}

function Catalog() {
  const toast = useToast();
  const invalidate = useInvalidate();
  const [editing, setEditing] = useState<Course | 'new' | null>(null);
  const [skillName, setSkillName] = useState('');
  const [skillCat, setSkillCat] = useState('');
  const courses = useQuery({ queryKey: ['learning-courses'], queryFn: () => api<Course[]>('/api/learning/courses') });
  const skills = useQuery({ queryKey: ['learning-skills'], queryFn: () => api<Skill[]>('/api/learning/skills') });
  const setStatus = useSubmit((c: Course) => api(`/api/learning/courses/${c.id}`, { method: 'PATCH', body: { status: c.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE' } }),
    (_r, c) => { toast('success', c.status === 'ACTIVE' ? 'Course archived' : 'Course restored'); invalidate(); });
  const addSkill = useSubmit(() => api('/api/learning/skills', { method: 'POST', body: { name: skillName, category: skillCat } }), () => { toast('success', 'Skill added'); setSkillName(''); setSkillCat(''); invalidate(); });
  const toggleSkill = useSubmit((s: Skill) => api(`/api/learning/skills/${s.id}`, { method: 'PATCH', body: { isActive: !s.isActive } }), () => invalidate());
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Card>
        <CardHeader title="Courses" description="Archived courses stay in people's history but cannot be assigned."
          actions={<Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>New course</Button>} />
        {setStatus.error && <div className="px-5 pb-3"><Alert>{setStatus.error}</Alert></div>}
        {courses.error ? <div className="p-5"><Alert>{errText(courses.error)}</Alert></div> : (
          <Table caption="Courses">
            <thead><tr><Th>Course</Th><Th>Category</Th><Th className="text-right">Open</Th><Th className="text-right">Completed</Th><Th>Status</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
            <tbody>
              {courses.isPending ? <SkeletonRows cols={6} rows={4} /> : !courses.data.length ? (
                <tr><td colSpan={6}><EmptyState icon={BookOpenCheck} title="No courses yet" description="Add the first course to the catalog." /></td></tr>
              ) : courses.data.map((c) => (
                <tr key={c.id}>
                  <Td><span className="font-medium">{c.title}</span>{c.isMandatory && <span className="ml-2"><Badge tone="warning">Mandatory</Badge></span>}<span className="block text-xs text-muted">{delLabel(c.delivery)}{c.durationHours ? ` · ${c.durationHours} h` : ''}{c.validityMonths ? ` · repeat every ${c.validityMonths} months${c.autoRecertify ? ', re-assigned automatically' : ''}` : ''}</span></Td>
                  <Td>{catLabel(c.category)}</Td>
                  <Td className="text-right tabular-nums">{c.activeEnrollments}</Td>
                  <Td className="text-right tabular-nums">{c.completions}</Td>
                  <Td>{c.status === 'ACTIVE' ? <Badge tone="success">Active</Badge> : <Badge>Archived</Badge>}</Td>
                  <Td className="text-right whitespace-nowrap">
                    <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditing(c)}>Edit</Button>
                    <Button size="sm" variant="ghost" onClick={() => setStatus.mutate(c)}>{c.status === 'ACTIVE' ? 'Archive' : 'Restore'}</Button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <Card>
        <CardHeader title="Skills catalog" description="Employees can rate themselves on active skills." />
        <form noValidate className="flex flex-wrap items-end gap-3 px-5 pb-4" onSubmit={(e) => { e.preventDefault(); addSkill.mutate(); }}>
          <Field label="Skill" required error={addSkill.errors.name} className="w-56">{(p) => <Input {...p} value={skillName} onChange={(e) => setSkillName(e.target.value)} />}</Field>
          <Field label="Category" className="w-48">{(p) => <Input {...p} value={skillCat} onChange={(e) => setSkillCat(e.target.value)} />}</Field>
          <Button type="submit" icon={<Plus className="size-4" />} loading={addSkill.isPending}>Add skill</Button>
        </form>
        {skills.error ? <div className="p-5"><Alert>{errText(skills.error)}</Alert></div> : skills.isPending ? <div className="p-5"><Skeleton className="h-16" /></div> : (
          <ul className="flex flex-wrap gap-2 px-5 pb-5">
            {skills.data.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => toggleSkill.mutate(s)} title={s.isActive ? 'Click to deactivate' : 'Click to reactivate'}
                  className={`rounded-full border px-3 py-1 text-sm ${s.isActive ? 'border-line-strong' : 'border-dashed border-line text-muted line-through'}`}>
                  {s.name} <span className="text-xs text-muted">· {s.holders}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {editing && <CourseDialog course={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

type LearnTab = 'mine' | 'certifications' | 'skills' | 'team' | 'verify' | 'catalog' | 'automation';
export function LearningPage() {
  const { can } = useAuth();
  const tabs: TabDef<LearnTab>[] = [
    ...(can('learning.self') ? [{ id: 'mine' as const, label: 'My learning' }, { id: 'certifications' as const, label: 'Certifications' }, { id: 'skills' as const, label: 'Skills' }] : []),
    ...(can('learning.read') || can('learning.manage') ? [{ id: 'team' as const, label: 'Team' }] : []),
    ...(can('learning.manage') ? [{ id: 'verify' as const, label: 'Verify' }, { id: 'catalog' as const, label: 'Catalog' }, { id: 'automation' as const, label: 'Automation' }] : []),
  ];
  const [tab, setTab] = useUrlTab(tabs, tabs[0]?.id ?? 'mine');
  return (
    <>
      <PageHeader title="Learning" description="Courses, certifications and skills. Completions and ratings are recorded by people and confirmed by someone else."
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Learning' }]} />
      <Tabs tabs={tabs} active={tab} onChange={setTab} label="Learning sections" />
      <TabPanel id={tab}>
        {tab === 'mine' && <MyLearning />}
        {tab === 'certifications' && <Certifications view="mine" />}
        {tab === 'skills' && <MySkills />}
        {tab === 'team' && <TeamLearning />}
        {tab === 'verify' && <Certifications view="review" />}
        {tab === 'catalog' && <Catalog />}
        {tab === 'automation' && <LearningAutomation />}
      </TabPanel>
    </>
  );
}
