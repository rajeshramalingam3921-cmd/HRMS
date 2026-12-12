import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, CalendarPlus, Check, ChevronLeft, ChevronRight, Circle, Clock, Inbox, Pencil, Play, Plus, SlidersHorizontal, Trash2, X } from 'lucide-react';
import {
  ACCRUAL_TYPES, LEAVE_APPROVAL_KINDS, LEAVE_APPROVAL_KIND_LABELS, LEAVE_STATUSES, LEAVE_STATUS_LABELS, type LeaveApprovalStepView,
  type CalendarEntry, type Holiday, type LeaveBalance, type LeaveLedgerEntry, type LeavePreview, type LeaveRequestItem,
  type LeaveStatusValue, type LeaveType, type Paginated,
} from '@peopleos/shared';
import { api, ApiError, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDays, formatNumber, humanize, monthRange, shiftMonth, todayIn, weekdayShort } from '../lib/format';
import { EmployeePicker } from '../components/EmployeePicker';
import { RequestStatus } from '../components/RequestStatus';
import { Button, IconButton } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { ConfirmDialog, Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { Pagination, SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { TabPanel, Tabs, useUrlTab, type TabDef } from '../components/ui/Tabs';
import { useToast } from '../components/ui/Toast';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ACCRUAL_LABELS: Record<(typeof ACCRUAL_TYPES)[number], string> = { ANNUAL: 'Credited yearly', MONTHLY: 'Accrues monthly', NONE: 'No automatic credit' };
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
const dateRangeLabel = (r: Pick<LeaveRequestItem, 'startDate' | 'endDate' | 'halfDay'>) =>
  r.startDate === r.endDate
    ? `${formatDate(r.startDate)}${r.halfDay ? ` · ${r.halfDay === 'FIRST_HALF' ? 'first half' : 'second half'}` : ''}`
    : `${formatDate(r.startDate)} – ${formatDate(r.endDate)}`;

const stepName = (s: Pick<LeaveApprovalStepView, 'kind' | 'approverName' | 'fallback'>) =>
  `${LEAVE_APPROVAL_KIND_LABELS[s.kind]}${s.approverName ? ` · ${s.approverName}` : ''}${s.fallback ? ' (no manager)' : ''}`;
const STEP_ICON = { APPROVED: Check, REJECTED: X, WAITING: Clock, UPCOMING: Circle, SKIPPED: Circle } as const;
const STEP_TONE = { APPROVED: 'text-success', REJECTED: 'text-danger', WAITING: 'text-warning', UPCOMING: 'text-muted', SKIPPED: 'text-muted' } as const;
const STEP_STATE = { APPROVED: 'approved', REJECTED: 'rejected', WAITING: 'waiting', UPCOMING: 'next', SKIPPED: 'not needed' } as const;

/** The request's approval chain, one line per step. Hidden for single-step requests that are already decided. */
function ApprovalSteps({ steps, compact }: { steps: LeaveApprovalStepView[]; compact?: boolean }) {
  if (steps.length === 0 || (compact && steps.length === 1 && steps[0]!.state !== 'WAITING')) return null;
  return (
    <ol className="mt-1.5 space-y-0.5" aria-label="Approval steps">
      {steps.map((s) => {
        const Icon = STEP_ICON[s.state];
        return (
          <li key={s.step} className="flex items-start gap-1.5 text-xs">
            <Icon className={`mt-px size-3.5 shrink-0 ${STEP_TONE[s.state]}`} aria-hidden />
            <span className={s.state === 'UPCOMING' || s.state === 'SKIPPED' ? 'text-muted' : ''}>
              {stepName(s)} <span className="text-muted">— {STEP_STATE[s.state]}{s.decidedBy && s.decidedBy !== s.approverName ? ` by ${s.decidedBy}` : ''}</span>
              {s.note && !compact && <span className="block text-muted">“{s.note}”</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function useLeaveTypes() {
  return useQuery({ queryKey: ['leave-types'], queryFn: () => api<LeaveType[]>('/api/leave/types') });
}
function useCompanyToday() {
  const q = useQuery({ queryKey: ['work-week'], queryFn: () => api<{ weeklyOffDays: number[]; timezone: string }>('/api/settings/work-week') });
  return { today: todayIn(q.data?.timezone ?? 'Asia/Kolkata'), workWeek: q.data };
}

// ---------------------------------------------------------------- Apply
function ApplyDialog({ onClose }: { onClose: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const types = useLeaveTypes();
  const { today } = useCompanyToday();
  const active = (types.data ?? []).filter((t) => t.isActive);
  const [v, setV] = useState({ leaveTypeId: '', startDate: today, endDate: today, halfDay: '' as '' | 'FIRST_HALF' | 'SECOND_HALF', reason: '' });
  const [onBehalf, setOnBehalf] = useState<{ id: string; label: string } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const type = active.find((t) => t.id === v.leaveTypeId);
  useEffect(() => { if (!v.leaveTypeId && active[0]) setV((s) => ({ ...s, leaveTypeId: active[0]!.id })); }, [active, v.leaveTypeId]);

  const single = v.startDate === v.endDate;
  const body = {
    leaveTypeId: v.leaveTypeId, startDate: v.startDate, endDate: v.endDate,
    halfDay: single && v.halfDay && type?.allowHalfDay ? v.halfDay : null, reason: v.reason || undefined, employeeId: onBehalf?.id,
  };
  const ready = !!v.leaveTypeId && !!v.startDate && !!v.endDate && v.endDate >= v.startDate;
  const preview = useQuery({
    queryKey: ['leave-preview', body],
    queryFn: () => api<LeavePreview>('/api/leave/preview', { method: 'POST', body }),
    enabled: ready, retry: false,
  });
  const submit = useMutation({
    mutationFn: () => api<{ days: number }>('/api/leave/requests', { method: 'POST', body }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['leave'] });
      toast('success', `Leave request for ${formatDays(r.days)} submitted for approval`);
      onClose();
    },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError(errText(e)); },
  });
  const p = preview.data;
  const short = p && p.available !== null && p.days > p.available;
  return (
    <Dialog open onClose={onClose} title="Apply for leave" footer={
      <><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" form="apply-form" loading={submit.isPending} disabled={!ready || !!short || p?.days === 0}>Submit request</Button></>
    }>
      {types.isPending ? <Skeleton className="h-40" /> : active.length === 0 ? (
        <EmptyState icon={CalendarDays} title="No leave types set up" description="An HR administrator needs to add leave types before leave can be requested." />
      ) : (
        <form id="apply-form" noValidate className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); setError(null); setErrors({}); submit.mutate(); }}>
          {error && <Alert>{error}</Alert>}
          {can('leave.manage') && (
            <Field label="On behalf of" hint="Leave empty to apply for yourself" error={errors.employeeId}>
              {(fp) => <EmployeePicker id={fp.id} value={onBehalf} onChange={setOnBehalf} />}
            </Field>
          )}
          <Field label="Leave type" required error={errors.leaveTypeId}>{(fp) => (
            <Select {...fp} value={v.leaveTypeId} onChange={(e) => setV({ ...v, leaveTypeId: e.target.value })}>
              {active.map((t) => <option key={t.id} value={t.id}>{t.name}{t.isPaid ? '' : ' (unpaid)'}</option>)}
            </Select>)}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="From" required error={errors.startDate}>{(fp) => (
              <Input {...fp} type="date" value={v.startDate} onChange={(e) => setV({ ...v, startDate: e.target.value, endDate: v.endDate < e.target.value ? e.target.value : v.endDate })} />)}
            </Field>
            <Field label="To" required error={errors.endDate}>{(fp) => <Input {...fp} type="date" min={v.startDate} value={v.endDate} onChange={(e) => setV({ ...v, endDate: e.target.value })} />}</Field>
          </div>
          {single && type?.allowHalfDay && (
            <Field label="Duration" error={errors.halfDay}>{(fp) => (
              <Select {...fp} value={v.halfDay} onChange={(e) => setV({ ...v, halfDay: e.target.value as typeof v.halfDay })}>
                <option value="">Full day</option><option value="FIRST_HALF">First half</option><option value="SECOND_HALF">Second half</option>
              </Select>)}
            </Field>
          )}
          <Field label="Reason" error={errors.reason}>{(fp) => <Textarea {...fp} maxLength={500} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} />}</Field>
          <div aria-live="polite" className="rounded-[var(--radius-control)] border border-line bg-surface-2 p-3 text-sm">
            {!ready ? <p className="text-muted">Choose dates to see how many days this uses.</p>
              : preview.isFetching && !p ? <Skeleton className="h-4 w-1/2" />
              : preview.error ? <p className="text-danger">{errText(preview.error)}</p>
              : p ? (
                <>
                  <p><span className="font-semibold">{formatDays(p.days)}</span> will be deducted{p.available !== null && <> · <span className={short ? 'font-semibold text-danger' : ''}>{formatNumber(p.available)} available</span></>}</p>
                  {p.excludedDates.length > 0 && <p className="mt-1 text-muted">Not counted: {p.excludedDates.map((d) => `${formatDate(d.date)} (${d.reason})`).join(', ')}</p>}
                  {short && <p className="mt-1 text-danger">This is more than your available balance.</p>}
                  {p.approvers.length > 0 && <p className="mt-1 text-muted">Approval: {p.approvers.join(' → ')}</p>}
                </>
              ) : null}
          </div>
        </form>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------- Request table (shared by mine / approvals / all)
function DecisionDialog({ request, action, onClose }: { request: LeaveRequestItem; action: 'approve' | 'reject'; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api<{ final: boolean }>(`/api/leave/requests/${request.id}/${action}`, { method: 'POST', body: { note: note || undefined } }),
    onSuccess: async (res) => {
      await qc.invalidateQueries({ queryKey: ['leave'] }); await qc.invalidateQueries({ queryKey: ['dashboard'] });
      const next = request.approvals.find((s) => s.state === 'UPCOMING');
      toast('success', action === 'reject' ? 'Leave rejected' : res.final ? 'Leave approved' : `Approved at your step; sent to ${next ? LEAVE_APPROVAL_KIND_LABELS[next.kind].toLowerCase() : 'the next approver'}`);
      onClose();
    },
    onError: (e) => setError(errText(e)),
  });
  return (
    <Dialog open onClose={onClose} size="sm" title={action === 'approve' ? 'Approve leave' : 'Reject leave'}
      description={`${request.employee.fullName} · ${request.leaveType.name} · ${dateRangeLabel(request)} (${formatDays(request.days)})`}
      footer={<><Button onClick={onClose}>Cancel</Button>
        <Button variant={action === 'approve' ? 'primary' : 'danger'} loading={m.isPending} disabled={action === 'reject' && !note.trim()} onClick={() => m.mutate()}>
          {action === 'approve' ? 'Approve' : 'Reject'}</Button></>}>
      <div className="space-y-3">
        {error && <Alert>{error}</Alert>}
        {request.reason && <p className="text-sm"><span className="text-muted">Reason given:</span> {request.reason}</p>}
        <Field label={action === 'reject' ? 'Reason for rejecting' : 'Note (optional)'} required={action === 'reject'}>
          {(fp) => <Textarea {...fp} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />}
        </Field>
      </div>
    </Dialog>
  );
}

function RequestsTable({ view, showEmployee, emptyTitle, emptyText }: { view: 'mine' | 'approvals' | 'all'; showEmployee: boolean; emptyTitle: string; emptyText: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<'' | LeaveStatusValue>('');
  const [deciding, setDeciding] = useState<{ r: LeaveRequestItem; action: 'approve' | 'reject' } | null>(null);
  const [cancelling, setCancelling] = useState<LeaveRequestItem | null>(null);
  const { data, isPending, error } = useQuery({
    queryKey: ['leave', 'requests', view, status, page],
    queryFn: () => api<Paginated<LeaveRequestItem>>(`/api/leave/requests${qs({ view, status: status || undefined, page, pageSize: 20 })}`),
  });
  const cancel = useMutation({
    mutationFn: (r: LeaveRequestItem) => api(`/api/leave/requests/${r.id}/cancel`, { method: 'POST', body: {} }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['leave'] }); toast('success', 'Leave request cancelled'); setCancelling(null); },
    onError: (e) => { toast('error', errText(e)); setCancelling(null); },
  });
  const cols = showEmployee ? 6 : 5;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <p className="text-sm text-muted">{data ? `${formatNumber(data.total)} request${data.total === 1 ? '' : 's'}` : ' '}</p>
        <label className="flex items-center gap-2 text-[13px] text-muted">Status
          <Select className="w-36" value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(1); }}>
            <option value="">{view === 'approvals' ? 'Pending' : 'All'}</option>
            {LEAVE_STATUSES.map((s) => <option key={s} value={s}>{LEAVE_STATUS_LABELS[s]}</option>)}
          </Select>
        </label>
      </div>
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
        <Table caption="Leave requests">
          <thead><tr>
            {showEmployee && <Th>Employee</Th>}<Th>Type</Th><Th>Dates</Th><Th className="hidden md:table-cell">Days</Th><Th>Status</Th><Th className="w-40"><span className="sr-only">Actions</span></Th>
          </tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={cols} /> : data?.items.map((r) => (
              <tr key={r.id} className="hover:bg-surface-2">
                {showEmployee && <Td><p className="font-medium">{r.employee.fullName}</p><p className="text-xs text-muted">{r.employee.employeeCode}</p></Td>}
                <Td><p>{r.leaveType.name}</p>{r.reason && <p className="max-w-56 truncate text-xs text-muted" title={r.reason}>{r.reason}</p>}</Td>
                <Td className="whitespace-nowrap">{dateRangeLabel(r)}</Td>
                <Td className="hidden md:table-cell">{formatNumber(r.days)}</Td>
                <Td>
                  <RequestStatus status={r.status} />
                  {r.status === 'PENDING' && r.approvals.length > 1 && <p className="mt-1 text-xs text-muted">Step {Math.min(r.approvals.filter((a) => a.state === 'APPROVED').length + 1, r.approvals.length)} of {r.approvals.length}</p>}
                  <ApprovalSteps steps={r.approvals} compact />
                  {r.decidedBy && r.approvals.length <= 1 && <p className="mt-1 text-xs text-muted">by {r.decidedBy}</p>}
                  {r.decisionNote && <p className="max-w-48 truncate text-xs text-muted" title={r.decisionNote}>“{r.decisionNote}”</p>}
                </Td>
                <Td>
                  <div className="flex justify-end gap-1.5">
                    {r.canDecide && <>
                      <Button size="sm" variant="primary" onClick={() => setDeciding({ r, action: 'approve' })}>Approve</Button>
                      <Button size="sm" onClick={() => setDeciding({ r, action: 'reject' })}>Reject</Button>
                    </>}
                    {r.canCancel && !r.canDecide && <Button size="sm" variant="ghost" onClick={() => setCancelling(r)}>Cancel</Button>}
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {data?.items.length === 0 && <EmptyState icon={Inbox} title={emptyTitle} description={emptyText} />}
      {data && data.total > data.pageSize && <Pagination page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
      {deciding && <DecisionDialog request={deciding.r} action={deciding.action} onClose={() => setDeciding(null)} />}
      <ConfirmDialog open={!!cancelling} onCancel={() => setCancelling(null)} onConfirm={() => cancelling && cancel.mutate(cancelling)} loading={cancel.isPending}
        title="Cancel this leave request?" confirmLabel="Cancel request" danger
        message={cancelling && <>{cancelling.leaveType.name}, {dateRangeLabel(cancelling)}. {cancelling.status === 'APPROVED' ? 'The days will be credited back to the balance.' : ''}</>} />
    </Card>
  );
}

// ---------------------------------------------------------------- My leave
function Balances({ year, employeeId }: { year: number; employeeId?: string }) {
  const { data, isPending, error } = useQuery({
    queryKey: ['leave', 'balances', year, employeeId],
    queryFn: () => api<LeaveBalance[]>(`/api/leave/balances${qs({ year, employeeId })}`),
  });
  if (error) return <Alert>{errText(error)}</Alert>;
  if (isPending) return <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28" />)}</div>;
  if (!data.length) return <Card><EmptyState icon={CalendarDays} title="No leave types yet" description="Balances appear here once HR sets up leave types and credits entitlements." /></Card>;
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label={`Leave balances for ${year}`}>
      {data.map((b) => (
        <li key={b.leaveTypeId} className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <div className="flex items-start justify-between gap-2">
            <p className="text-[13px] font-medium text-muted">{b.name}</p>
            {!b.isPaid && <Badge>Unpaid</Badge>}
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-ink">{formatNumber(b.available)}<span className="ml-1 text-sm font-normal text-muted">available</span></p>
          <dl className="mt-2 flex gap-3 text-xs text-muted">
            <div><dt className="inline">Credited </dt><dd className="inline tabular-nums text-ink">{formatNumber(b.credited)}</dd></div>
            <div><dt className="inline">Used </dt><dd className="inline tabular-nums text-ink">{formatNumber(b.used)}</dd></div>
            {b.pending > 0 && <div><dt className="inline">Pending </dt><dd className="inline tabular-nums text-ink">{formatNumber(b.pending)}</dd></div>}
          </dl>
        </li>
      ))}
    </ul>
  );
}

function Ledger({ year }: { year: number }) {
  const [open, setOpen] = useState(false);
  const { data, isPending, error } = useQuery({ queryKey: ['leave', 'ledger', year], queryFn: () => api<LeaveLedgerEntry[]>(`/api/leave/ledger${qs({ year })}`), enabled: open });
  return (
    <Card>
      <CardHeader title="Balance history" description="Every credit and deduction, in order. Entries are never edited — corrections are added as adjustments."
        actions={<Button size="sm" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide' : 'Show'}</Button>} />
      {open && (error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
        <Table caption="Leave balance history">
          <thead><tr><Th>Date</Th><Th>Type</Th><Th>Entry</Th><Th className="text-right">Days</Th><Th className="hidden md:table-cell">Note</Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={5} rows={3} /> : data?.map((l) => (
              <tr key={l.id}>
                <Td className="whitespace-nowrap">{formatDate(l.createdAt)}</Td>
                <Td>{l.leaveTypeCode}</Td>
                <Td>{humanize(l.kind.toLowerCase())}</Td>
                <Td className={`text-right tabular-nums ${l.amount < 0 ? 'text-danger' : 'text-success'}`}>{l.amount > 0 ? '+' : ''}{formatNumber(l.amount)}</Td>
                <Td className="hidden text-muted md:table-cell">{l.note}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ))}
      {open && data?.length === 0 && <p className="p-4 text-sm text-muted">No entries for {year}.</p>}
    </Card>
  );
}

function MyLeave({ year, setYear }: { year: number; setYear: (y: number) => void }) {
  const { me } = useAuth();
  if (!me?.employeeId) return <Card><EmptyState icon={CalendarDays} title="Not linked to an employee record" description="Ask an administrator to link your sign-in to your employee record to use leave self-service." /></Card>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-[15px] font-semibold">Balances</h2>
        <YearPicker year={year} setYear={setYear} />
      </div>
      <Balances year={year} />
      <h2 className="pt-2 text-[15px] font-semibold">My requests</h2>
      <RequestsTable view="mine" showEmployee={false} emptyTitle="No leave requests yet" emptyText="Use “Apply for leave” to request time off." />
      <Ledger year={year} />
    </div>
  );
}

function YearPicker({ year, setYear }: { year: number; setYear: (y: number) => void }) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Year">
      <IconButton label="Previous year" onClick={() => setYear(year - 1)}><ChevronLeft className="size-4" /></IconButton>
      <span className="min-w-12 text-center text-sm font-medium tabular-nums" aria-live="polite">{year}</span>
      <IconButton label="Next year" onClick={() => setYear(year + 1)}><ChevronRight className="size-4" /></IconButton>
    </div>
  );
}

// ---------------------------------------------------------------- Calendar
function TeamCalendar() {
  const { today } = useCompanyToday();
  const [month, setMonth] = useState(today.slice(0, 7));
  const { from, to } = monthRange(month);
  const { data, isPending, error } = useQuery({ queryKey: ['leave', 'calendar', from, to], queryFn: () => api<CalendarEntry[]>(`/api/leave/calendar${qs({ from, to })}`) });
  const byDate = useMemo(() => {
    const m = new Map<string, CalendarEntry[]>();
    for (const e of data ?? []) m.set(e.date, [...(m.get(e.date) ?? []), e]);
    return m;
  }, [data]);
  const first = new Date(`${from}T00:00:00Z`).getUTCDay();
  const days = Number(to.slice(8));
  const cells = [...Array<null>(first).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const label = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${from}T00:00:00Z`));
  return (
    <Card>
      <CardHeader title={label} description="Approved leave in your scope, and company holidays"
        actions={<div className="flex gap-1">
          <IconButton label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft className="size-4" /></IconButton>
          <Button size="sm" onClick={() => setMonth(today.slice(0, 7))}>Today</Button>
          <IconButton label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight className="size-4" /></IconButton>
        </div>} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
        <>
          {/* Grid for wider screens */}
          <div className="hidden p-3 md:block">
            <div className="grid grid-cols-7 gap-px overflow-hidden rounded-[var(--radius-control)] border border-line bg-line text-xs" role="grid" aria-label={label}>
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <div key={d} role="columnheader" className="bg-surface-2 px-2 py-1.5 font-semibold text-muted">{d}</div>)}
              {cells.map((d, i) => {
                const entries = d ? byDate.get(d) ?? [] : [];
                return (
                  <div key={i} role="gridcell" className={`min-h-24 bg-surface p-1.5 ${d === today ? 'ring-2 ring-inset ring-focus' : ''}`}>
                    {d && <>
                      <p className={`mb-1 tabular-nums ${d === today ? 'font-semibold text-ink' : 'text-muted'}`}>{Number(d.slice(8))}</p>
                      {isPending ? <Skeleton className="h-3 w-3/4" /> : (
                        <ul className="space-y-0.5">
                          {entries.slice(0, 3).map((e, j) => (
                            <li key={j} className={`truncate rounded px-1 py-0.5 ${e.type === 'HOLIDAY' ? 'bg-warning-soft text-warning' : 'bg-accent-soft text-ink'}`} title={e.label}>
                              {e.label}{e.halfDay ? ' (½)' : ''}
                            </li>
                          ))}
                          {entries.length > 3 && <li className="px-1 text-muted">+{entries.length - 3} more</li>}
                        </ul>
                      )}
                    </>}
                  </div>
                );
              })}
            </div>
          </div>
          {/* List for small screens */}
          <ul className="divide-y divide-line md:hidden">
            {isPending ? <li className="p-4"><Skeleton className="h-16" /></li> : [...byDate.entries()].map(([d, es]) => (
              <li key={d} className="flex gap-3 px-4 py-2.5 text-sm">
                <span className="w-20 shrink-0 text-muted">{weekdayShort(d)} {Number(d.slice(8))}</span>
                <span>{es.map((e) => e.label + (e.halfDay ? ' (½)' : '')).join(', ')}</span>
              </li>
            ))}
          </ul>
          {data?.length === 0 && <EmptyState icon={CalendarDays} title="Nothing scheduled" description="No approved leave or holidays this month." />}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- Settings (HR)
function TypeDialog({ type, onClose }: { type: LeaveType | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({
    code: type?.code ?? '', name: type?.name ?? '', isPaid: type?.isPaid ?? true, annualEntitlement: String(type?.annualEntitlement ?? 12),
    accrual: type?.accrual ?? 'ANNUAL', carryForwardMax: String(type?.carryForwardMax ?? 0), allowHalfDay: type?.allowHalfDay ?? true,
    allowNegative: type?.allowNegative ?? false, isActive: type?.isActive ?? true,
  });
  const [steps, setSteps] = useState(() => (type?.approvalSteps ?? [{ kind: 'MANAGER' as const, minDays: 0 }]).map((s) => ({ kind: s.kind, minDays: String(s.minDays) })));
  const unused = LEAVE_APPROVAL_KINDS.filter((k) => !steps.some((s) => s.kind === k));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => {
      const body = { ...v, annualEntitlement: Number(v.annualEntitlement), carryForwardMax: Number(v.carryForwardMax),
        approvalSteps: steps.map((s, i) => ({ kind: s.kind, minDays: i === 0 ? 0 : Number(s.minDays || 0) })) };
      return type ? api(`/api/leave/types/${type.id}`, { method: 'PATCH', body }) : api('/api/leave/types', { method: 'POST', body });
    },
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['leave-types'] }); await qc.invalidateQueries({ queryKey: ['leave'] }); toast('success', type ? 'Leave type updated' : 'Leave type added'); onClose(); },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError(errText(e)); },
  });
  return (
    <Dialog open onClose={onClose} title={type ? `Edit ${type.name}` : 'Add leave type'} footer={
      <><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="type-form" loading={m.isPending}>Save</Button></>}>
      <form id="type-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); m.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
          <Field label="Code" required error={errors.code}>{(p) => <Input {...p} value={v.code} maxLength={12} onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase() })} />}</Field>
          <Field label="Name" required error={errors.name}>{(p) => <Input {...p} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Days per year" required error={errors.annualEntitlement} hint="Multiples of 0.5">{(p) => <Input {...p} type="number" step="0.5" min="0" value={v.annualEntitlement} onChange={(e) => setV({ ...v, annualEntitlement: e.target.value })} />}</Field>
          <Field label="Crediting" error={errors.accrual}>{(p) => (
            <Select {...p} value={v.accrual} onChange={(e) => setV({ ...v, accrual: e.target.value as typeof v.accrual })}>
              {ACCRUAL_TYPES.map((a) => <option key={a} value={a}>{ACCRUAL_LABELS[a]}</option>)}
            </Select>)}
          </Field>
          <Field label="Carry forward up to" error={errors.carryForwardMax} hint="Unused days above this lapse at year end">{(p) => <Input {...p} type="number" step="0.5" min="0" value={v.carryForwardMax} onChange={(e) => setV({ ...v, carryForwardMax: e.target.value })} />}</Field>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Checkbox label="Paid leave" checked={v.isPaid} onChange={(e) => setV({ ...v, isPaid: e.target.checked })} />
          <Checkbox label="Allow half days" checked={v.allowHalfDay} onChange={(e) => setV({ ...v, allowHalfDay: e.target.checked })} />
          <Checkbox label="Allow negative balance" checked={v.allowNegative} onChange={(e) => setV({ ...v, allowNegative: e.target.checked })} />
          {type && <Checkbox label="Active" checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />}
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Approval steps</legend>
          <p className="text-xs text-muted">Requests go through these in order. Later steps can apply only to longer requests. Nobody approves two steps of the same request; a request with no manager goes to HR.</p>
          {Object.entries(errors).filter(([k]) => k.startsWith('approvalSteps')).map(([k, m]) => <p key={k} className="text-xs text-danger">{m}</p>)}
          <ol className="space-y-2">
            {steps.map((s, i) => (
              <li key={i} className="flex flex-wrap items-end gap-2 rounded-[var(--radius-control)] border border-line p-2">
                <span className="mb-2 w-6 text-center text-xs font-semibold text-muted" aria-hidden>{i + 1}</span>
                <Field label={`Step ${i + 1} approver`} className="min-w-40 flex-1">{(p) => (
                  <Select {...p} value={s.kind} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, kind: e.target.value as typeof s.kind } : x)))}>
                    {LEAVE_APPROVAL_KINDS.filter((k) => k === s.kind || unused.includes(k)).map((k) => <option key={k} value={k}>{LEAVE_APPROVAL_KIND_LABELS[k]}</option>)}
                  </Select>)}
                </Field>
                {i === 0 ? <p className="mb-2 text-xs text-muted">Every request</p> : (
                  <Field label={`Step ${i + 1} applies from (days)`} className="w-40">{(p) => (
                    <Input {...p} type="number" step="0.5" min="0" value={s.minDays} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, minDays: e.target.value } : x)))} />)}
                  </Field>)}
                {i > 0 && <IconButton label={`Remove step ${i + 1}`} onClick={() => setSteps(steps.filter((_, j) => j !== i))}><Trash2 className="size-4" /></IconButton>}
              </li>
            ))}
          </ol>
          {steps.length < 3 && unused.length > 0 && (
            <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setSteps([...steps, { kind: unused[0]!, minDays: steps[steps.length - 1]!.minDays || '0' }])}>Add step</Button>)}
        </fieldset>
      </form>
    </Dialog>
  );
}

function HolidayDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({ date: '', name: '', isOptional: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api('/api/holidays', { method: 'POST', body: v }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['holidays'] }); await qc.invalidateQueries({ queryKey: ['leave'] }); toast('success', 'Holiday added'); onClose(); },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError(errText(e)); },
  });
  return (
    <Dialog open onClose={onClose} size="sm" title="Add holiday" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="holiday-form" loading={m.isPending}>Add</Button></>}>
      <form id="holiday-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); m.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        <Field label="Date" required error={errors.date}>{(p) => <Input {...p} type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} />}</Field>
        <Field label="Name" required error={errors.name}>{(p) => <Input {...p} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
        <Checkbox label="Optional (restricted) holiday — still a working day" checked={v.isOptional} onChange={(e) => setV({ ...v, isOptional: e.target.checked })} />
      </form>
    </Dialog>
  );
}

function AdjustDialog({ year, onClose }: { year: number; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const types = useLeaveTypes();
  const [emp, setEmp] = useState<{ id: string; label: string } | null>(null);
  const [v, setV] = useState({ leaveTypeId: '', amount: '', note: '', year: String(year) });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api('/api/leave/adjustments', { method: 'POST', body: { employeeId: emp?.id, leaveTypeId: v.leaveTypeId || types.data?.[0]?.id, amount: Number(v.amount), note: v.note, year: Number(v.year) } }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['leave'] }); toast('success', 'Balance adjusted'); onClose(); },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError(errText(e)); },
  });
  return (
    <Dialog open onClose={onClose} title="Adjust a leave balance" description="Adds a ledger entry. Use a negative number to deduct." footer={
      <><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="adjust-form" loading={m.isPending} disabled={!emp}>Record adjustment</Button></>}>
      <form id="adjust-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); m.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        <Field label="Employee" required error={errors.employeeId}>{(p) => <EmployeePicker id={p.id} value={emp} onChange={setEmp} />}</Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Leave type" required error={errors.leaveTypeId} className="sm:col-span-2">{(p) => (
            <Select {...p} value={v.leaveTypeId} onChange={(e) => setV({ ...v, leaveTypeId: e.target.value })}>
              {types.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>)}
          </Field>
          <Field label="Year" required error={errors.year}>{(p) => <Input {...p} type="number" value={v.year} onChange={(e) => setV({ ...v, year: e.target.value })} />}</Field>
        </div>
        <Field label="Days" required error={errors.amount} hint="e.g. 2 or -1.5">{(p) => <Input {...p} type="number" step="0.5" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} />}</Field>
        <Field label="Reason" required error={errors.note}>{(p) => <Textarea {...p} value={v.note} maxLength={300} onChange={(e) => setV({ ...v, note: e.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

function LeaveSettings({ year, setYear }: { year: number; setYear: (y: number) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const types = useLeaveTypes();
  const { workWeek } = useCompanyToday();
  const holidays = useQuery({ queryKey: ['holidays', year], queryFn: () => api<Holiday[]>(`/api/holidays${qs({ year })}`) });
  const [editType, setEditType] = useState<LeaveType | null | 'new'>(null);
  const [addHoliday, setAddHoliday] = useState(false);
  const [adjust, setAdjust] = useState(false);
  const [confirmRun, setConfirmRun] = useState(false);
  const [removing, setRemoving] = useState<Holiday | null>(null);
  const [offDays, setOffDays] = useState<number[] | null>(null);
  const off = offDays ?? workWeek?.weeklyOffDays ?? [];

  const run = useMutation({
    mutationFn: () => api<{ employees: number; entriesCreated: number }>('/api/leave/allocations/run', { method: 'POST', body: { year } }),
    onSuccess: async (r) => { await qc.invalidateQueries({ queryKey: ['leave'] }); toast('success', `Allocation run complete: ${formatNumber(r.entriesCreated)} new ledger entries for ${formatNumber(r.employees)} employees`); setConfirmRun(false); },
    onError: (e) => { toast('error', errText(e)); setConfirmRun(false); },
  });
  const saveWeek = useMutation({
    mutationFn: () => api('/api/settings/work-week', { method: 'PUT', body: { weeklyOffDays: off } }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['work-week'] }); setOffDays(null); toast('success', 'Work week saved'); },
    onError: (e) => toast('error', errText(e)),
  });
  const remove = useMutation({
    mutationFn: (h: Holiday) => api(`/api/holidays/${h.id}`, { method: 'DELETE' }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['holidays'] }); toast('success', 'Holiday removed'); setRemoving(null); },
    onError: (e) => { toast('error', errText(e)); setRemoving(null); },
  });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Leave types" description="Entitlements and rules. These are your company's policy settings — confirm them against your leave policy and applicable law."
          actions={<Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditType('new')}>Add type</Button>} />
        <Table caption="Leave types">
          <thead><tr><Th>Type</Th><Th>Days / year</Th><Th className="hidden md:table-cell">Crediting</Th><Th className="hidden md:table-cell">Carry forward</Th><Th>Status</Th><Th className="w-12"><span className="sr-only">Edit</span></Th></tr></thead>
          <tbody>
            {types.isPending ? <SkeletonRows cols={6} rows={3} /> : types.data?.map((t) => (
              <tr key={t.id}>
                <Td><p className="font-medium">{t.name}</p><p className="text-xs text-muted">{t.code} · {t.isPaid ? 'Paid' : 'Unpaid'}{t.allowHalfDay ? ' · half days' : ''}{t.allowNegative ? ' · can go negative' : ''}</p>
                  <p className="text-xs text-muted">Approval: {t.approvalSteps.map((a, i) => `${LEAVE_APPROVAL_KIND_LABELS[a.kind]}${i > 0 && a.minDays > 0 ? ` (${formatNumber(a.minDays)}+ days)` : ''}`).join(' → ')}</p></Td>
                <Td className="tabular-nums">{formatNumber(t.annualEntitlement)}</Td>
                <Td className="hidden md:table-cell">{ACCRUAL_LABELS[t.accrual]}</Td>
                <Td className="hidden tabular-nums md:table-cell">{t.carryForwardMax > 0 ? `Up to ${formatNumber(t.carryForwardMax)}` : 'None'}</Td>
                <Td>{t.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                <Td><IconButton label={`Edit ${t.name}`} onClick={() => setEditType(t)}><Pencil className="size-4" /></IconButton></Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {types.data?.length === 0 && <EmptyState icon={CalendarDays} title="No leave types" description="Add the leave types your policy provides, e.g. earned, casual and sick leave." />}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Credit entitlements" description="Credits each active employee for the year (prorated from joining), carries forward unused days from the previous year up to each type's cap, and accrues monthly types up to the current month. Safe to re-run — nothing is credited twice." />
          <div className="flex flex-wrap items-center gap-3 p-4">
            <YearPicker year={year} setYear={setYear} />
            <Button variant="primary" icon={<Play className="size-4" />} onClick={() => setConfirmRun(true)}>Run for {year}</Button>
            <Button icon={<SlidersHorizontal className="size-4" />} onClick={() => setAdjust(true)}>Manual adjustment</Button>
          </div>
        </Card>
        <Card>
          <CardHeader title="Work week" description={`Weekly off days are excluded from leave and attendance. Time zone: ${workWeek?.timezone ?? '—'}`} />
          <div className="space-y-3 p-4">
            <fieldset>
              <legend className="sr-only">Weekly off days</legend>
              <div className="flex flex-wrap gap-2">
                {WEEKDAYS.map((d, i) => {
                  const on = off.includes(i);
                  return (
                    <button key={d} type="button" aria-pressed={on} onClick={() => setOffDays(on ? off.filter((x) => x !== i) : [...off, i])}
                      className={`h-8 rounded-full border px-3 text-[13px] ${on ? 'border-primary bg-primary text-on-primary' : 'border-line-strong bg-surface hover:bg-surface-2'}`}>
                      {d.slice(0, 3)}<span className="sr-only">{on ? ' (off)' : ' (working)'}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <p className="text-xs text-muted">Highlighted days are off.</p>
            <Button size="sm" variant="primary" disabled={offDays === null} loading={saveWeek.isPending} onClick={() => saveWeek.mutate()}>Save work week</Button>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title={`Holidays ${year}`} actions={<Button size="sm" icon={<CalendarPlus className="size-4" />} onClick={() => setAddHoliday(true)}>Add holiday</Button>} />
        <Table caption={`Holidays in ${year}`}>
          <thead><tr><Th>Date</Th><Th>Holiday</Th><Th className="hidden md:table-cell">Applies to</Th><Th className="w-12"><span className="sr-only">Remove</span></Th></tr></thead>
          <tbody>
            {holidays.isPending ? <SkeletonRows cols={4} rows={3} /> : holidays.data?.map((h) => (
              <tr key={h.id}>
                <Td className="whitespace-nowrap">{weekdayShort(h.date)}, {formatDate(h.date)}</Td>
                <Td>{h.name} {h.isOptional && <Badge>Optional</Badge>}</Td>
                <Td className="hidden md:table-cell">{h.branchName ?? 'All locations'}</Td>
                <Td><IconButton label={`Remove ${h.name}`} onClick={() => setRemoving(h)}><Trash2 className="size-4" /></IconButton></Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {holidays.data?.length === 0 && <EmptyState icon={CalendarDays} title={`No holidays for ${year}`} description="Add your company's holiday list for the year." />}
      </Card>

      {editType && <TypeDialog type={editType === 'new' ? null : editType} onClose={() => setEditType(null)} />}
      {addHoliday && <HolidayDialog onClose={() => setAddHoliday(false)} />}
      {adjust && <AdjustDialog year={year} onClose={() => setAdjust(false)} />}
      <ConfirmDialog open={confirmRun} onCancel={() => setConfirmRun(false)} onConfirm={() => run.mutate()} loading={run.isPending}
        title={`Credit leave entitlements for ${year}?`} confirmLabel="Run allocation"
        message="This adds ledger credits for every active employee. Running it again only adds what is missing." />
      <ConfirmDialog open={!!removing} onCancel={() => setRemoving(null)} onConfirm={() => removing && remove.mutate(removing)} loading={remove.isPending} danger
        title="Remove holiday?" confirmLabel="Remove" message={removing && <>{removing.name} on {formatDate(removing.date)}. Existing approved leave is not recalculated.</>} />
    </div>
  );
}

// ---------------------------------------------------------------- Page
type LeaveTab = 'mine' | 'approvals' | 'calendar' | 'all' | 'settings';

export function LeavePage() {
  const { can, me } = useAuth();
  const { today } = useCompanyToday();
  const [year, setYear] = useState(() => Number(today.slice(0, 4)));
  const [applying, setApplying] = useState(false);
  const canApprove = can('leave.approve') || can('leave.manage');
  const pending = useQuery({
    queryKey: ['leave', 'requests', 'approvals', 'count'],
    queryFn: () => api<Paginated<LeaveRequestItem>>(`/api/leave/requests${qs({ view: 'approvals', pageSize: 1 })}`),
    enabled: canApprove,
  });
  const tabs: TabDef<LeaveTab>[] = [
    ...(can('leave.self') ? [{ id: 'mine' as const, label: 'My leave' }] : []),
    ...(canApprove ? [{ id: 'approvals' as const, label: 'Approvals', count: pending.data?.total }] : []),
    { id: 'calendar', label: 'Calendar' },
    ...(can('leave.read') || can('leave.manage') ? [{ id: 'all' as const, label: 'All requests' }] : []),
    ...(can('leave.manage') ? [{ id: 'settings' as const, label: 'Settings' }] : []),
  ];
  const [tab, setTab] = useUrlTab(tabs, tabs[0]!.id);
  const canApply = (can('leave.self') && !!me?.employeeId) || can('leave.manage');
  return (
    <>
      <PageHeader title="Leave" description="Balances, requests, approvals and holidays"
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Leave' }]}
        actions={canApply && <Button variant="primary" icon={<CalendarPlus className="size-4" />} onClick={() => setApplying(true)}>Apply for leave</Button>} />
      <Tabs tabs={tabs} active={tab} onChange={setTab} label="Leave sections" />
      <TabPanel id={tab}>
        {tab === 'mine' && <MyLeave year={year} setYear={setYear} />}
        {tab === 'approvals' && <RequestsTable view="approvals" showEmployee emptyTitle="Nothing waiting for you" emptyText="Leave requests from people you approve for will appear here." />}
        {tab === 'calendar' && <TeamCalendar />}
        {tab === 'all' && <RequestsTable view="all" showEmployee emptyTitle="No leave requests" emptyText="Requests in your scope will appear here." />}
        {tab === 'settings' && <LeaveSettings year={year} setYear={setYear} />}
      </TabPanel>
      {applying && <ApplyDialog onClose={() => setApplying(false)} />}
    </>
  );
}
