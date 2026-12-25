import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Play, Plus, RefreshCcw, Workflow } from 'lucide-react';
import {
  EMPLOYMENT_TYPES, EMPLOYMENT_TYPE_LABELS,
  type Course, type CourseAssignmentRule, type LearningAutomationOverview,
} from '@peopleos/shared';
import { api } from '../lib/api';
import { errText, useSubmit } from '../lib/forms';
import { useOrgLookups } from '../lib/hooks';
import { formatDate, formatDateTime } from '../lib/format';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { ConfirmDialog, Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Field, Input, Select } from '../components/ui/Form';
import { Table, Td, Th } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';

const KEY = ['learning-automation'];

function who(r: CourseAssignmentRule) {
  const parts = [r.department, r.branch, r.designation, r.employmentType && EMPLOYMENT_TYPE_LABELS[r.employmentType]].filter(Boolean);
  const scope = parts.length ? parts.join(' · ') : 'Everyone in the company';
  return r.appliesTo === 'NEW_JOINERS' ? `${scope} — joining from ${formatDate(r.effectiveFrom)}` : scope;
}

function RuleDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { departments, branches, designations } = useOrgLookups();
  const courses = useQuery({ queryKey: ['learning-courses'], queryFn: () => api<Course[]>('/api/learning/courses') });
  const active = courses.data?.filter((c) => c.status === 'ACTIVE') ?? [];
  const [v, setV] = useState({ courseId: '', appliesTo: 'NEW_JOINERS', departmentId: '', branchId: '', designationId: '', employmentType: '', dueDays: '30' });
  const m = useSubmit(() => api('/api/learning/automation/rules', { method: 'POST', body: {
    ...v, courseId: v.courseId || active[0]?.id, dueDays: Number(v.dueDays || 0), employmentType: v.employmentType || null,
  } }), async () => {
    await qc.invalidateQueries({ queryKey: KEY });
    toast('success', 'Rule added. It applies at the next run.');
    onClose();
  });
  return (
    <Dialog open onClose={onClose} title="New assignment rule" description="Assigns a course to the employees who match. Leave a field empty to match everyone."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="rule-form" loading={m.isPending}>Add rule</Button></>}>
      <form id="rule-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <div className="sm:col-span-2"><Alert>{m.error}</Alert></div>}
        <Field label="Course" required error={m.errors.courseId} className="sm:col-span-2">{(p) => (
          <Select {...p} value={v.courseId || active[0]?.id || ''} onChange={(e) => setV({ ...v, courseId: e.target.value })}>
            {active.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </Select>)}
        </Field>
        <Field label="Who" className="sm:col-span-2">{(p) => (
          <Select {...p} value={v.appliesTo} onChange={(e) => setV({ ...v, appliesTo: e.target.value })}>
            <option value="NEW_JOINERS">New joiners from today</option>
            <option value="EVERYONE">Everyone who matches, including current employees</option>
          </Select>)}
        </Field>
        <Field label="Department" error={m.errors.departmentId}>{(p) => (
          <Select {...p} value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}>
            <option value="">Any department</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>)}
        </Field>
        <Field label="Branch" error={m.errors.branchId}>{(p) => (
          <Select {...p} value={v.branchId} onChange={(e) => setV({ ...v, branchId: e.target.value })}>
            <option value="">Any branch</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>)}
        </Field>
        <Field label="Designation" error={m.errors.designationId}>{(p) => (
          <Select {...p} value={v.designationId} onChange={(e) => setV({ ...v, designationId: e.target.value })}>
            <option value="">Any designation</option>{designations.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
          </Select>)}
        </Field>
        <Field label="Employment type">{(p) => (
          <Select {...p} value={v.employmentType} onChange={(e) => setV({ ...v, employmentType: e.target.value })}>
            <option value="">Any type</option>{EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{EMPLOYMENT_TYPE_LABELS[t]}</option>)}
          </Select>)}
        </Field>
        <Field label="Due after (days)" required error={m.errors.dueDays} hint="Counted from the day it is assigned">{(p) => (
          <Input {...p} type="number" min="1" max="365" value={v.dueDays} onChange={(e) => setV({ ...v, dueDays: e.target.value })} />)}
        </Field>
        {v.appliesTo === 'EVERYONE' && <div className="sm:col-span-2"><Alert tone="info">Everyone who matches and has not taken this course gets it at the next run, and is notified in PeopleOS.</Alert></div>}
      </form>
    </Dialog>
  );
}

export function LearningAutomation() {
  const toast = useToast();
  const qc = useQueryClient();
  const { data, isPending, error } = useQuery({ queryKey: KEY, queryFn: () => api<LearningAutomationOverview>('/api/learning/automation') });
  const [adding, setAdding] = useState(false);
  const [stopping, setStopping] = useState<CourseAssignmentRule | null>(null);
  const run = useSubmit(() => api<{ recertifications: number; ruleAssignments: number }>('/api/learning/automation/run', { method: 'POST', body: {} }), async (r) => {
    await qc.invalidateQueries({ queryKey: KEY });
    await qc.invalidateQueries({ queryKey: ['learning-enrollments'] });
    toast('success', r.recertifications + r.ruleAssignments === 0 ? 'Nothing new to assign' : `Assigned ${r.recertifications} recertification(s) and ${r.ruleAssignments} course(s) by rule`);
  });
  const toggle = useSubmit((r: CourseAssignmentRule) => api(`/api/learning/automation/rules/${r.id}`, { method: 'PATCH', body: { isActive: !r.isActive } }), async (_x, r) => {
    await qc.invalidateQueries({ queryKey: KEY });
    toast('success', r.isActive ? 'Rule stopped' : 'Rule turned back on');
    setStopping(null);
  });

  if (error) return <Alert>{errText(error)}</Alert>;
  if (isPending) return <Skeleton className="h-80" />;
  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 p-5">
          <div className="flex items-start gap-3">
            <Bot className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden />
            <div>
              <p className="font-medium">{data.schedule.builtIn ? `Runs every day after ${data.schedule.time}` : 'Built-in daily run is off'}</p>
              <p className="text-sm text-muted">
                {data.schedule.builtIn
                  ? 'The daily job assigns recertifications and rule-based courses, in the company’s time zone.'
                  : 'Recertifications and rule-based courses are assigned when the daily job runs. Your administrator can turn on the built-in schedule or run the job from cron.'}
                {' '}You can also run it now; running it twice does not assign anything twice.
              </p>
            </div>
          </div>
          <Button variant="primary" icon={<Play className="size-4" />} loading={run.isPending} onClick={() => run.mutate()}>Run now</Button>
        </div>
        {run.error && <div className="px-5 pb-5"><Alert>{run.error}</Alert></div>}
      </Card>

      <Card>
        <CardHeader title="Assignment rules" description="Courses given automatically to employees who match. Stop a rule to end it; rules are kept for the record."
          actions={<Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add rule</Button>} />
        <Table caption="Assignment rules">
          <thead><tr><Th>Course</Th><Th>Who</Th><Th className="hidden md:table-cell">Due</Th><Th className="hidden md:table-cell">Assigned</Th><Th>Status</Th><Th className="text-right"><span className="sr-only">Actions</span></Th></tr></thead>
          <tbody>
            {data.rules.map((r) => (
              <tr key={r.id}>
                <Td><p className="font-medium">{r.course.title}</p>{r.course.status === 'ARCHIVED' && <p className="text-xs text-muted">Course archived — rule paused</p>}</Td>
                <Td className="text-sm">{who(r)}</Td>
                <Td className="hidden md:table-cell">{r.dueDays} days</Td>
                <Td className="hidden tabular-nums md:table-cell">{r.assignedSoFar}</Td>
                <Td>{r.isActive ? <Badge tone="success">Active</Badge> : <Badge>Stopped</Badge>}</Td>
                <Td className="text-right">
                  <Button size="sm" variant="ghost" loading={toggle.isPending && toggle.variables?.id === r.id}
                    onClick={() => (r.isActive ? setStopping(r) : toggle.mutate(r))}>{r.isActive ? 'Stop' : 'Turn on'}</Button>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {data.rules.length === 0 && <EmptyState icon={Workflow} title="No rules yet" description="Add a rule to give new joiners their induction courses automatically." />}
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Recertifying courses" description="Turned on per course in the catalog. Shows people whose completion expires within the lead time." />
          {data.recertifyingCourses.length === 0 ? <EmptyState icon={RefreshCcw} title="None turned on" description="Edit a course with a validity period and tick “Re-assign automatically”." /> : (
            <ul className="divide-y divide-line">
              {data.recertifyingCourses.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 px-5 py-3">
                  <div><p className="font-medium">{c.title}</p><p className="text-xs text-muted">Valid {c.validityMonths} months · re-assigned {c.recertLeadDays} days before expiry</p></div>
                  <Badge tone={c.dueSoon ? 'warning' : 'neutral'}>{c.dueSoon} due</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Recent runs" />
          {data.runs.length === 0 ? <EmptyState icon={Bot} title="No runs yet" description="Runs appear here once the daily job or “Run now” has run." /> : (
            <ul className="divide-y divide-line">
              {data.runs.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <div><p>{formatDateTime(r.createdAt)}</p><p className="text-xs text-muted">{r.trigger === 'MANUAL' ? `Run by ${r.runBy ?? 'a user'}` : 'Scheduled'}</p></div>
                  <p className="text-right text-xs text-muted">{r.recertifications} recertification{r.recertifications === 1 ? '' : 's'}<br />{r.ruleAssignments} by rule</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {adding && <RuleDialog onClose={() => setAdding(false)} />}
      <ConfirmDialog open={!!stopping} onCancel={() => setStopping(null)} onConfirm={() => stopping && toggle.mutate(stopping)} loading={toggle.isPending}
        title="Stop this rule?" confirmLabel="Stop rule" message={stopping && <>No one new gets “{stopping.course.title}” from this rule. Courses already assigned stay as they are.</>} />
    </div>
  );
}
