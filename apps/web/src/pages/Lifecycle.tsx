import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ClipboardList, LogOut, Plus, Trash2, UserPlus } from 'lucide-react';
import { TASK_ASSIGNEE_LABELS, TASK_ASSIGNEES, type Checklist, type ChecklistTask, type ChecklistTemplate } from '@peopleos/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errText, useSubmit } from '../lib/forms';
import { formatDate, formatDateTime, todayIn } from '../lib/format';
import { EmployeePicker } from '../components/EmployeePicker';
import { StatusBadge } from '../components/StatusBadge';
import { Button, IconButton } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { ConfirmDialog, Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { TabPanel, Tabs, useUrlTab, type TabDef } from '../components/ui/Tabs';
import { useToast } from '../components/ui/Toast';

type Kind = 'ONBOARDING' | 'OFFBOARDING';
const KIND_LABEL: Record<Kind, string> = { ONBOARDING: 'Onboarding', OFFBOARDING: 'Exit' };

function Progress({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Tasks done">
        <div className="h-full rounded-full bg-success" style={{ width: `${pct}%` }} />
      </div>
      <span className="text-xs tabular-nums text-muted">{done}/{total}</span>
    </div>
  );
}

function StartDialog({ kind, onClose }: { kind: Kind; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const templates = useQuery({ queryKey: ['checklist-templates'], queryFn: () => api<ChecklistTemplate[]>('/api/lifecycle/templates') });
  const [emp, setEmp] = useState<{ id: string; label: string } | null>(null);
  const [v, setV] = useState({ templateId: '', date: todayIn('Asia/Kolkata'), exitReason: '' });
  const m = useSubmit(() => api(`/api/employees/${emp?.id ?? 'none'}/${kind === 'ONBOARDING' ? 'onboarding' : 'offboarding'}`, { method: 'POST', body: kind === 'ONBOARDING'
    ? { templateId: v.templateId, anchorDate: v.date } : { templateId: v.templateId, lastWorkingDay: v.date, exitReason: v.exitReason } }), () => {
    toast('success', kind === 'ONBOARDING' ? 'Onboarding started' : 'Exit started; the employee is now on notice period');
    void qc.invalidateQueries({ queryKey: ['checklists'] }); onClose();
  });
  const options = templates.data?.filter((t) => t.kind === kind && t.isActive) ?? [];
  return (
    <Dialog open onClose={onClose} title={kind === 'ONBOARDING' ? 'Start onboarding' : 'Start an exit'}
      description={kind === 'OFFBOARDING' ? 'The employee moves to notice period. The exit is final only when you complete it after the last working day.' : undefined}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant={kind === 'OFFBOARDING' ? 'danger' : 'primary'} type="submit" form="start-form" loading={m.isPending} disabled={!emp}>Start</Button></>}>
      <form id="start-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        <Field label="Employee" required>{(p) => <EmployeePicker id={p.id} value={emp} onChange={setEmp} />}</Field>
        <Field label="Checklist template" required error={m.errors.templateId}>{(p) => (
          <Select {...p} value={v.templateId} onChange={(e) => setV({ ...v, templateId: e.target.value })}>
            <option value="">Choose…</option>{options.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.tasks.length} tasks)</option>)}
          </Select>)}</Field>
        <Field label={kind === 'ONBOARDING' ? 'Joining date' : 'Last working day'} required error={m.errors.anchorDate ?? m.errors.lastWorkingDay}
          hint="Task due dates are counted from this date">{(p) => <Input {...p} type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} />}</Field>
        {kind === 'OFFBOARDING' && <Field label="Reason for exit" required error={m.errors.exitReason}>{(p) => <Textarea {...p} rows={2} value={v.exitReason} onChange={(e) => setV({ ...v, exitReason: e.target.value })} />}</Field>}
      </form>
    </Dialog>
  );
}

function ChecklistList() {
  const { can } = useAuth();
  const manage = can('lifecycle.manage');
  const [kind, setKind] = useState<'' | Kind>('');
  const [status, setStatus] = useState<'OPEN' | 'COMPLETED' | 'CANCELLED' | ''>('OPEN');
  const [start, setStart] = useState<Kind | null>(null);
  const { data, isPending, error } = useQuery({
    queryKey: ['checklists', kind, status],
    queryFn: () => api<Checklist[]>(`/api/lifecycle/checklists?${new URLSearchParams({ ...(kind ? { kind } : {}), ...(status ? { status } : {}) })}`),
  });
  return (
    <Card>
      <CardHeader title={manage ? 'Checklists' : 'My checklists and my team’s'} description="Tasks assigned to HR, IT, the manager and the employee."
        actions={manage && <div className="flex gap-2">
          <Button size="sm" icon={<UserPlus className="size-4" />} onClick={() => setStart('ONBOARDING')}>Start onboarding</Button>
          <Button size="sm" icon={<LogOut className="size-4" />} onClick={() => setStart('OFFBOARDING')}>Start exit</Button>
        </div>} />
      <div className="flex flex-wrap gap-3 px-5 pb-3">
        <Select aria-label="Kind" className="w-40" value={kind} onChange={(e) => setKind(e.target.value as Kind | '')}><option value="">All kinds</option><option value="ONBOARDING">Onboarding</option><option value="OFFBOARDING">Exit</option></Select>
        <Select aria-label="Status" className="w-40" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}><option value="OPEN">Open</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option><option value="">All</option></Select>
      </div>
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : !isPending && !data?.length ? (
        <EmptyState icon={ClipboardList} title="No checklists" description="Onboarding starts when someone is hired; exits start from here." />
      ) : (
        <Table caption="Checklists">
          <thead><tr><Th>Employee</Th><Th>Checklist</Th><Th className="hidden md:table-cell">Date</Th><Th>Progress</Th><Th className="hidden md:table-cell">Status</Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={5} rows={3} /> : data?.map((c) => (
              <tr key={c.id} className="hover:bg-surface-2">
                <Td><Link to={`/lifecycle/${c.id}`} className="font-medium text-ink underline-offset-2 hover:underline">{c.employeeName}</Link><p className="text-xs text-muted">{c.employeeCode}</p></Td>
                <Td><Badge tone={c.kind === 'ONBOARDING' ? 'info' : 'warning'}>{KIND_LABEL[c.kind]}</Badge> <span className="text-sm text-muted">{c.templateName}</span></Td>
                <Td className="hidden tabular-nums md:table-cell">{formatDate(c.anchorDate)}</Td>
                <Td><Progress done={c.done} total={c.total} />{c.overdue > 0 && c.status === 'OPEN' && <p className="text-xs text-danger">{c.overdue} overdue</p>}</Td>
                <Td className="hidden md:table-cell">{c.status === 'OPEN' ? <Badge tone="warning">Open</Badge> : c.status === 'COMPLETED' ? <Badge tone="success">Completed</Badge> : <Badge>Cancelled</Badge>}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {start && <StartDialog kind={start} onClose={() => setStart(null)} />}
    </Card>
  );
}

function TemplateDialog({ initial, onClose }: { initial?: ChecklistTemplate; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState({ kind: initial?.kind ?? 'ONBOARDING' as Kind, name: initial?.name ?? '', isActive: initial?.isActive ?? true });
  const [tasks, setTasks] = useState(initial?.tasks.map((t) => ({ title: t.title, assignee: t.assignee, dueOffsetDays: String(t.dueOffsetDays) })) ?? [{ title: '', assignee: 'HR' as const, dueOffsetDays: '0' }]);
  const m = useSubmit(() => api(initial ? `/api/lifecycle/templates/${initial.id}` : '/api/lifecycle/templates', { method: initial ? 'PUT' : 'POST', body: {
    ...v, tasks: tasks.map((t) => ({ ...t, dueOffsetDays: Number(t.dueOffsetDays) || 0 })),
  } }), () => { toast('success', 'Template saved'); void qc.invalidateQueries({ queryKey: ['checklist-templates'] }); onClose(); });
  const set = (i: number, patch: Partial<(typeof tasks)[number]>) => setTasks(tasks.map((t, j) => (i === j ? { ...t, ...patch } : t)));
  return (
    <Dialog open onClose={onClose} title={initial ? 'Edit template' : 'New checklist template'} size="lg" description="Changes apply to checklists started from now on."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="tpl-form" loading={m.isPending}>Save</Button></>}>
      <form id="tpl-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required error={m.errors.name}>{(p) => <Input {...p} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
          <Field label="Kind">{(p) => (
            <Select {...p} value={v.kind} disabled={!!initial} onChange={(e) => setV({ ...v, kind: e.target.value as Kind })}><option value="ONBOARDING">Onboarding</option><option value="OFFBOARDING">Exit</option></Select>)}</Field>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-[13px] font-medium">Tasks</legend>
          {m.errors.tasks && <p className="text-xs text-danger" role="alert">{m.errors.tasks}</p>}
          {tasks.map((t, i) => (
            <div key={i} className="grid grid-cols-[1fr_8rem_6rem_auto] items-start gap-2">
              <Input aria-label={`Task ${i + 1}`} placeholder="Task" value={t.title} aria-invalid={!!m.errors[`tasks.${i}.title`] || undefined} onChange={(e) => set(i, { title: e.target.value })} />
              <Select aria-label={`Task ${i + 1} owner`} value={t.assignee} onChange={(e) => set(i, { assignee: e.target.value as typeof t.assignee })}>
                {TASK_ASSIGNEES.map((a) => <option key={a} value={a}>{TASK_ASSIGNEE_LABELS[a]}</option>)}
              </Select>
              <Input aria-label={`Task ${i + 1} due offset in days`} type="number" value={t.dueOffsetDays} onChange={(e) => set(i, { dueOffsetDays: e.target.value })} />
              <IconButton label={`Remove task ${i + 1}`} disabled={tasks.length === 1} onClick={() => setTasks(tasks.filter((_, j) => j !== i))}><Trash2 className="size-4" /></IconButton>
            </div>
          ))}
          <p className="text-xs text-muted">Due offset: days after the joining date or last working day (negative means before).</p>
          <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setTasks([...tasks, { title: '', assignee: 'HR', dueOffsetDays: '0' }])}>Add task</Button>
        </fieldset>
        <Checkbox label="Active" checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />
      </form>
    </Dialog>
  );
}

function Templates() {
  const [editing, setEditing] = useState<ChecklistTemplate | 'new' | null>(null);
  const { data, isPending, error } = useQuery({ queryKey: ['checklist-templates'], queryFn: () => api<ChecklistTemplate[]>('/api/lifecycle/templates') });
  return (
    <Card>
      <CardHeader title="Templates" actions={<Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>New template</Button>} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
        <Table caption="Checklist templates">
          <thead><tr><Th>Name</Th><Th>Kind</Th><Th className="text-right">Tasks</Th><Th>Status</Th><Th><span className="sr-only">Edit</span></Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={5} rows={2} /> : data?.map((t) => (
              <tr key={t.id}>
                <Td className="font-medium">{t.name}</Td><Td>{KIND_LABEL[t.kind]}</Td><Td className="text-right tabular-nums">{t.tasks.length}</Td>
                <Td>{t.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                <Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setEditing(t)}>Edit</Button></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {editing && <TemplateDialog initial={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

export function LifecyclePage() {
  const { can } = useAuth();
  const tabs: TabDef<'checklists' | 'templates'>[] = [{ id: 'checklists', label: 'Checklists' }, ...(can('lifecycle.manage') ? [{ id: 'templates' as const, label: 'Templates' }] : [])];
  const [tab, setTab] = useUrlTab(tabs, 'checklists');
  return (
    <>
      <PageHeader title="Onboarding & exits" description="Joining and exit checklists. Status changes happen only when HR records them." crumbs={[{ label: 'Home', to: '/' }, { label: 'Onboarding & exits' }]} />
      {tabs.length > 1 && <Tabs tabs={tabs} active={tab} onChange={setTab} label="Onboarding sections" />}
      <TabPanel id={tab}>{tab === 'templates' ? <Templates /> : <ChecklistList />}</TabPanel>
    </>
  );
}

function TaskRow({ t, checklistId }: { t: ChecklistTask; checklistId: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const m = useSubmit((status: string) => api(`/api/lifecycle/tasks/${t.id}`, { method: 'PATCH', body: { status } }), () => {
    void qc.invalidateQueries({ queryKey: ['checklist', checklistId] }); void qc.invalidateQueries({ queryKey: ['checklists'] });
  });
  const overdue = t.status === 'PENDING' && t.dueDate < todayIn('Asia/Kolkata');
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
      <div className="flex min-w-0 items-start gap-3">
        <input type="checkbox" aria-label={`Mark "${t.title}" done`} className="mt-0.5 size-4 accent-[var(--color-success)]" checked={t.status !== 'PENDING'}
          disabled={!t.canUpdate || m.isPending} onChange={(e) => m.mutate(e.target.checked ? 'DONE' : 'PENDING', { onError: (e) => toast('error', errText(e)) })} />
        <div className="min-w-0">
          <p className={`text-sm ${t.status !== 'PENDING' ? 'text-muted line-through' : 'font-medium'}`}>{t.title}</p>
          <p className="text-xs text-muted">{TASK_ASSIGNEE_LABELS[t.assignee]} · due {formatDate(t.dueDate)}
            {t.completedBy && ` · ${t.status === 'NOT_APPLICABLE' ? 'marked not applicable' : 'done'} by ${t.completedBy}${t.completedAt ? `, ${formatDateTime(t.completedAt)}` : ''}`}</p>
          {t.note && <p className="text-xs text-muted">{t.note}</p>}
        </div>
      </div>
      <div className="flex items-center gap-2">
        {overdue && <Badge tone="danger">Overdue</Badge>}
        {t.status === 'NOT_APPLICABLE' && <Badge>Not applicable</Badge>}
        {t.canUpdate && t.status === 'PENDING' && <Button size="sm" variant="ghost" onClick={() => m.mutate('NOT_APPLICABLE')}>Not applicable</Button>}
      </div>
    </li>
  );
}

export function ChecklistPage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<'exit' | 'cancel' | null>(null);
  const [revoke, setRevoke] = useState(false);
  const { data: c, isPending, error } = useQuery({ queryKey: ['checklist', id], queryFn: () => api<Checklist>(`/api/lifecycle/checklists/${id}`) });
  const done = () => { setConfirm(null); void qc.invalidateQueries({ queryKey: ['checklist', id] }); void qc.invalidateQueries({ queryKey: ['checklists'] }); };
  const exit = useSubmit(() => api(`/api/lifecycle/checklists/${id}/complete-exit`, { method: 'POST', body: { revokeAccess: revoke } }), () => { toast('success', 'Exit completed'); done(); });
  const cancel = useSubmit(() => api(`/api/lifecycle/checklists/${id}/cancel`, { method: 'POST' }), () => { toast('success', 'Checklist cancelled'); done(); });
  const manage = can('lifecycle.manage');
  return (
    <>
      <PageHeader title={c ? `${KIND_LABEL[c.kind]}: ${c.employeeName}` : 'Checklist'} crumbs={[{ label: 'Home', to: '/' }, { label: 'Onboarding & exits', to: '/lifecycle' }, { label: c?.employeeName ?? '…' }]}
        actions={c && manage && c.status === 'OPEN' && (
          <div className="flex gap-2">
            {c.kind === 'OFFBOARDING' && <Button size="sm" variant="danger" icon={<CheckCircle2 className="size-4" />} onClick={() => setConfirm('exit')}>Complete exit</Button>}
            <Button size="sm" onClick={() => setConfirm('cancel')}>{c.kind === 'OFFBOARDING' ? 'Withdraw exit' : 'Cancel checklist'}</Button>
          </div>
        )} />
      {error ? <Alert>{errText(error)}</Alert> : isPending || !c ? <Skeleton className="h-64" /> : (
        <Card>
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3 border-b border-line p-5 text-sm">
            <div><p className="text-xs text-muted">Employee</p><Link to={`/employees/${c.employeeId}`} className="font-medium underline-offset-2 hover:underline">{c.employeeName}</Link> <span className="text-muted">{c.employeeCode}</span></div>
            <div><p className="text-xs text-muted">Employee status</p><StatusBadge status={c.employeeStatus as never} /></div>
            <div><p className="text-xs text-muted">{c.kind === 'ONBOARDING' ? 'Joining date' : 'Last working day'}</p><p className="tabular-nums">{formatDate(c.anchorDate)}</p></div>
            <div><p className="text-xs text-muted">Progress</p><Progress done={c.done} total={c.total} /></div>
            <div><p className="text-xs text-muted">Checklist</p>{c.status === 'OPEN' ? <Badge tone="warning">Open</Badge> : c.status === 'COMPLETED' ? <Badge tone="success">Completed</Badge> : <Badge>Cancelled</Badge>}</div>
          </div>
          <ul className="divide-y divide-line">{c.tasks?.map((t) => <TaskRow key={t.id} t={t} checklistId={c.id} />)}</ul>
          {c.status === 'OPEN' && <p className="border-t border-line px-5 py-3 text-xs text-muted">You can tick only the tasks assigned to you. HR can update every task.</p>}
        </Card>
      )}
      <ConfirmDialog open={confirm === 'exit'} onCancel={() => setConfirm(null)} onConfirm={() => exit.mutate()} loading={exit.isPending} danger confirmLabel="Complete exit"
        title="Complete this exit?" message={<div className="space-y-3">
          {exit.error && <Alert>{exit.error}</Alert>}
          <p>The employee's status becomes Exited, effective {c ? formatDate(c.anchorDate) : ''}. This is recorded in their employment history.</p>
          {can('user.manage') && <Checkbox label="Also suspend their PeopleOS sign-in for this company" checked={revoke} onChange={(e) => setRevoke(e.target.checked)} />}
        </div>} />
      <ConfirmDialog open={confirm === 'cancel'} onCancel={() => setConfirm(null)} onConfirm={() => cancel.mutate()} loading={cancel.isPending}
        title={c?.kind === 'OFFBOARDING' ? 'Withdraw this exit?' : 'Cancel this checklist?'} confirmLabel={c?.kind === 'OFFBOARDING' ? 'Withdraw exit' : 'Cancel checklist'}
        message={<>{cancel.error && <Alert>{cancel.error}</Alert>}{c?.kind === 'OFFBOARDING' ? 'The employee returns to Active and the exit date is cleared.' : 'Open tasks will no longer be tracked.'}</>} />
    </>
  );
}
