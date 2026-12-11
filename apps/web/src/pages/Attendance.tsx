import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Clock, Inbox, LogIn, LogOut, Pencil, Plus, Timer, Users } from 'lucide-react';
import {
  LEAVE_STATUSES, LEAVE_STATUS_LABELS,
  type AttendanceDay, type AttendanceSummaryRow, type AttendanceToday, type DayStatus, type LeaveStatusValue, type Paginated,
  type RegularizationItem, type Shift,
} from '@peopleos/shared';
import { api, ApiError, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatMinutes, formatNumber, monthRange, shiftMonth, timeIn, todayIn, weekdayShort } from '../lib/format';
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

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

const DAY_LABEL: Record<DayStatus, string> = {
  PRESENT: 'Present', HALF_DAY: 'Half day', ABSENT: 'Absent', IN_PROGRESS: 'Checked in', LEAVE: 'On leave',
  HALF_DAY_LEAVE: 'Half-day leave', HOLIDAY: 'Holiday', WEEKLY_OFF: 'Weekly off', UPCOMING: 'Upcoming',
};
const DAY_TONE: Record<DayStatus, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  PRESENT: 'success', HALF_DAY: 'warning', ABSENT: 'danger', IN_PROGRESS: 'info', LEAVE: 'info',
  HALF_DAY_LEAVE: 'info', HOLIDAY: 'neutral', WEEKLY_OFF: 'neutral', UPCOMING: 'neutral',
};
function DayBadge({ status }: { status: DayStatus }) {
  return <Badge tone={DAY_TONE[status]}><span className="size-1.5 rounded-full bg-current" aria-hidden />{DAY_LABEL[status]}</Badge>;
}

function useCompanyTz() {
  const q = useQuery({ queryKey: ['work-week'], queryFn: () => api<{ weeklyOffDays: number[]; timezone: string }>('/api/settings/work-week') });
  const tz = q.data?.timezone ?? 'Asia/Kolkata';
  return { tz, today: todayIn(tz) };
}

const hhmmIn = (iso: string | null, tz: string) =>
  iso ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '';

// ---------------------------------------------------------------- Today
function LiveClock({ tz }: { tz: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 15_000); return () => clearInterval(t); }, []);
  return <span className="tabular-nums">{new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true }).format(now)}</span>;
}

function TodayCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isPending, error } = useQuery({ queryKey: ['attendance', 'today'], queryFn: () => api<AttendanceToday>('/api/attendance/today') });
  const punch = useMutation({
    mutationFn: (kind: 'check-in' | 'check-out') => api<{ lateMinutes?: number; workedMinutes?: number }>(`/api/attendance/${kind}`, { method: 'POST', body: {} }),
    onSuccess: async (r, kind) => {
      await qc.invalidateQueries({ queryKey: ['attendance'] });
      await qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast('success', kind === 'check-in'
        ? `Checked in${r.lateMinutes ? ` · ${r.lateMinutes} min after shift start` : ''}`
        : `Checked out · ${formatMinutes(r.workedMinutes ?? 0)} worked`);
    },
    onError: (e) => toast('error', errText(e)),
  });
  if (error) return <Alert>{errText(error)}</Alert>;
  if (isPending) return <Skeleton className="h-44" />;
  const rec = data.record;
  const state = !rec?.checkIn ? 'out' : !rec.checkOut ? 'in' : 'done';
  return (
    <Card>
      <div className="grid gap-4 p-5 md:grid-cols-[1fr_auto] md:items-center">
        <div>
          <p className="text-[13px] text-muted">{weekdayShort(data.date)}, {formatDate(data.date)} · {data.timezone}</p>
          <p className="mt-1 text-3xl font-semibold tracking-tight text-ink"><LiveClock tz={data.timezone} /></p>
          <p className="mt-1 text-sm text-muted">
            {data.shift ? <>Shift: {data.shift.name} ({data.shift.startTime}–{data.shift.endTime}, {data.shift.graceMinutes} min grace)</> : 'No shift configured — standard 09:00–18:00 rules apply'}
          </p>
          {!data.isWorkingDay && <p className="mt-2"><Badge tone="info">Not a working day: {data.nonWorkingReason}</Badge></p>}
        </div>
        <div className="flex flex-col items-start gap-2 md:items-end">
          {state === 'out' && <Button variant="primary" icon={<LogIn className="size-4" />} loading={punch.isPending} onClick={() => punch.mutate('check-in')}>Check in</Button>}
          {state === 'in' && <Button variant="primary" icon={<LogOut className="size-4" />} loading={punch.isPending} onClick={() => punch.mutate('check-out')}>Check out</Button>}
          {state === 'done' && <DayBadge status={rec!.status} />}
          <p className="text-xs text-muted">Web check-in records time and IP address only. No location or biometric verification is performed.</p>
        </div>
      </div>
      {rec?.checkIn && (
        <dl className="grid grid-cols-2 gap-4 border-t border-line p-4 text-sm sm:grid-cols-4">
          <div><dt className="text-xs text-muted">Check in</dt><dd className="font-medium">{timeIn(rec.checkIn, data.timezone)}</dd></div>
          <div><dt className="text-xs text-muted">Check out</dt><dd className="font-medium">{timeIn(rec.checkOut, data.timezone)}</dd></div>
          <div><dt className="text-xs text-muted">Late by</dt><dd className="font-medium">{rec.lateMinutes ? `${rec.lateMinutes} min` : '—'}</dd></div>
          <div><dt className="text-xs text-muted">Worked</dt><dd className="font-medium">{formatMinutes(rec.workedMinutes)}</dd></div>
        </dl>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- Days
function CorrectionDialog({ day, tz, onClose }: { day: AttendanceDay; tz: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({ checkIn: hhmmIn(day.checkIn, tz) || '09:00', checkOut: hhmmIn(day.checkOut, tz) || '18:00', reason: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api('/api/attendance/regularizations', { method: 'POST', body: { date: day.date, ...v } }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['attendance'] }); toast('success', 'Correction sent for approval'); onClose(); },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError(errText(e)); },
  });
  return (
    <Dialog open onClose={onClose} size="sm" title="Request attendance correction" description={`${weekdayShort(day.date)}, ${formatDate(day.date)} · times in ${tz}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="reg-form" loading={m.isPending}>Send for approval</Button></>}>
      <form id="reg-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); m.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Check in" required error={errors.checkIn}>{(p) => <Input {...p} type="time" value={v.checkIn} onChange={(e) => setV({ ...v, checkIn: e.target.value })} />}</Field>
          <Field label="Check out" required error={errors.checkOut}>{(p) => <Input {...p} type="time" value={v.checkOut} onChange={(e) => setV({ ...v, checkOut: e.target.value })} />}</Field>
        </div>
        <Field label="Reason" required error={errors.reason} hint="e.g. forgot to check out, on client site">{(p) => <Textarea {...p} maxLength={500} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

function MonthNav({ month, setMonth, today }: { month: string; setMonth: (m: string) => void; today: string }) {
  const label = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Month">
      <IconButton label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft className="size-4" /></IconButton>
      <span className="min-w-32 text-center text-sm font-medium" aria-live="polite">{label}</span>
      <IconButton label="Next month" onClick={() => setMonth(shiftMonth(month, 1))} disabled={month >= today.slice(0, 7)}><ChevronRight className="size-4" /></IconButton>
    </div>
  );
}

function DaysTable({ employeeId, allowCorrection }: { employeeId?: string; allowCorrection: boolean }) {
  const { tz, today } = useCompanyTz();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [correcting, setCorrecting] = useState<AttendanceDay | null>(null);
  const { from, to } = monthRange(month);
  const { data, isPending, error } = useQuery({
    queryKey: ['attendance', 'days', employeeId, from, to],
    queryFn: () => api<AttendanceDay[]>(`/api/attendance/days${qs({ from, to, employeeId })}`),
  });
  const totals = (data ?? []).reduce((a, d) => ({
    present: a.present + (d.status === 'PRESENT' ? 1 : 0), absent: a.absent + (d.status === 'ABSENT' ? 1 : 0),
    late: a.late + (d.lateMinutes > 0 ? 1 : 0), worked: a.worked + d.workedMinutes,
  }), { present: 0, absent: 0, late: 0, worked: 0 });
  return (
    <Card>
      <CardHeader title="Daily attendance" description={data ? `${totals.present} present · ${totals.absent} absent · ${totals.late} late · ${formatMinutes(totals.worked)} worked` : undefined}
        actions={<MonthNav month={month} setMonth={setMonth} today={today} />} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
        <Table caption="Daily attendance">
          <thead><tr><Th>Date</Th><Th>Status</Th><Th>In</Th><Th>Out</Th><Th className="hidden md:table-cell">Worked</Th><Th className="hidden md:table-cell">Late</Th>{allowCorrection && <Th className="w-32"><span className="sr-only">Actions</span></Th>}</tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={allowCorrection ? 7 : 6} /> : data?.map((d) => (
              <tr key={d.date} className={d.date === today ? 'bg-accent-soft/40' : 'hover:bg-surface-2'}>
                <Td className="whitespace-nowrap"><span className="inline-block w-9 text-muted">{weekdayShort(d.date)}</span>{formatDate(d.date)}</Td>
                <Td><DayBadge status={d.status} />{d.note && d.note !== DAY_LABEL[d.status] && <p className="mt-0.5 text-xs text-muted">{d.note}</p>}</Td>
                <Td className="tabular-nums">{timeIn(d.checkIn, tz)}</Td>
                <Td className="tabular-nums">{timeIn(d.checkOut, tz)}</Td>
                <Td className="hidden tabular-nums md:table-cell">{formatMinutes(d.workedMinutes)}</Td>
                <Td className="hidden tabular-nums md:table-cell">{d.lateMinutes ? `${d.lateMinutes} min` : '—'}</Td>
                {allowCorrection && (
                  <Td>{d.date <= today && !['HOLIDAY', 'WEEKLY_OFF', 'LEAVE', 'UPCOMING'].includes(d.status) &&
                    <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setCorrecting(d)}>Correct</Button>}</Td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {correcting && <CorrectionDialog day={correcting} tz={tz} onClose={() => setCorrecting(null)} />}
    </Card>
  );
}

// ---------------------------------------------------------------- Regularizations
function RegDecision({ item, action, onClose }: { item: RegularizationItem; action: 'approve' | 'reject'; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api(`/api/attendance/regularizations/${item.id}/${action}`, { method: 'POST', body: { note: note || undefined } }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['attendance'] }); await qc.invalidateQueries({ queryKey: ['dashboard'] }); toast('success', action === 'approve' ? 'Correction approved' : 'Correction rejected'); onClose(); },
    onError: (e) => setError(errText(e)),
  });
  return (
    <Dialog open onClose={onClose} size="sm" title={action === 'approve' ? 'Approve correction' : 'Reject correction'}
      description={`${item.employee.fullName} · ${formatDate(item.date)} · ${item.checkIn}–${item.checkOut}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant={action === 'approve' ? 'primary' : 'danger'} loading={m.isPending} disabled={action === 'reject' && !note.trim()} onClick={() => m.mutate()}>{action === 'approve' ? 'Approve' : 'Reject'}</Button></>}>
      <div className="space-y-3">
        {error && <Alert>{error}</Alert>}
        <p className="text-sm"><span className="text-muted">Reason given:</span> {item.reason}</p>
        {action === 'approve' && <p className="text-xs text-muted">Approving replaces the recorded times for this day. The previous times are kept in the audit log.</p>}
        <Field label={action === 'reject' ? 'Reason for rejecting' : 'Note (optional)'} required={action === 'reject'}>{(p) => <Textarea {...p} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />}</Field>
      </div>
    </Dialog>
  );
}

function Regularizations({ view }: { view: 'mine' | 'approvals' }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<'' | LeaveStatusValue>('');
  const [deciding, setDeciding] = useState<{ item: RegularizationItem; action: 'approve' | 'reject' } | null>(null);
  const [cancelling, setCancelling] = useState<RegularizationItem | null>(null);
  const { data, isPending, error } = useQuery({
    queryKey: ['attendance', 'regularizations', view, status, page],
    queryFn: () => api<Paginated<RegularizationItem>>(`/api/attendance/regularizations${qs({ view, status: status || undefined, page, pageSize: 20 })}`),
  });
  const cancel = useMutation({
    mutationFn: (r: RegularizationItem) => api(`/api/attendance/regularizations/${r.id}/cancel`, { method: 'POST', body: {} }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['attendance'] }); toast('success', 'Correction request withdrawn'); setCancelling(null); },
    onError: (e) => { toast('error', errText(e)); setCancelling(null); },
  });
  const showEmp = view === 'approvals';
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
        <Table caption="Attendance corrections">
          <thead><tr>{showEmp && <Th>Employee</Th>}<Th>Date</Th><Th>Requested times</Th><Th className="hidden md:table-cell">Reason</Th><Th>Status</Th><Th className="w-40"><span className="sr-only">Actions</span></Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={showEmp ? 6 : 5} /> : data?.items.map((r) => (
              <tr key={r.id} className="hover:bg-surface-2">
                {showEmp && <Td><p className="font-medium">{r.employee.fullName}</p><p className="text-xs text-muted">{r.employee.employeeCode}</p></Td>}
                <Td className="whitespace-nowrap">{formatDate(r.date)}</Td>
                <Td className="tabular-nums">{r.checkIn} – {r.checkOut}</Td>
                <Td className="hidden max-w-64 truncate md:table-cell" >{r.reason}</Td>
                <Td><RequestStatus status={r.status} />{r.decisionNote && <p className="max-w-48 truncate text-xs text-muted" title={r.decisionNote}>“{r.decisionNote}”</p>}</Td>
                <Td>
                  <div className="flex justify-end gap-1.5">
                    {r.canDecide && <>
                      <Button size="sm" variant="primary" onClick={() => setDeciding({ item: r, action: 'approve' })}>Approve</Button>
                      <Button size="sm" onClick={() => setDeciding({ item: r, action: 'reject' })}>Reject</Button>
                    </>}
                    {view === 'mine' && r.status === 'PENDING' && <Button size="sm" variant="ghost" onClick={() => setCancelling(r)}>Withdraw</Button>}
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {data?.items.length === 0 && <EmptyState icon={Inbox} title={view === 'approvals' ? 'Nothing waiting for you' : 'No correction requests'} description={view === 'approvals' ? 'Attendance corrections from people you approve for will appear here.' : 'Use “Correct” on a day in your attendance to request a change.'} />}
      {data && data.total > data.pageSize && <Pagination page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
      {deciding && <RegDecision item={deciding.item} action={deciding.action} onClose={() => setDeciding(null)} />}
      <ConfirmDialog open={!!cancelling} onCancel={() => setCancelling(null)} onConfirm={() => cancelling && cancel.mutate(cancelling)} loading={cancel.isPending}
        title="Withdraw this correction request?" confirmLabel="Withdraw" message={cancelling && `Correction for ${formatDate(cancelling.date)}.`} />
    </Card>
  );
}

// ---------------------------------------------------------------- Team
function TeamSummary() {
  const { today } = useCompanyTz();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [viewing, setViewing] = useState<{ id: string; label: string } | null>(null);
  const { from, to } = monthRange(month);
  const end = to > today ? today : to;
  const { data, isPending, error } = useQuery({
    queryKey: ['attendance', 'summary', from, end],
    queryFn: () => api<AttendanceSummaryRow[]>(`/api/attendance/summary${qs({ from, to: end })}`),
    enabled: from <= end,
  });
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Team summary" description={`Working days from ${formatDate(from)} to ${formatDate(end)}, for people in your scope`} actions={<MonthNav month={month} setMonth={setMonth} today={today} />} />
        {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
          <Table caption="Team attendance summary">
            <thead><tr><Th>Employee</Th><Th className="text-right">Present</Th><Th className="text-right">Half day</Th><Th className="text-right">Absent</Th><Th className="text-right">Leave</Th><Th className="hidden text-right md:table-cell">Late</Th><Th className="hidden text-right md:table-cell">Worked</Th><Th className="w-20"><span className="sr-only">Details</span></Th></tr></thead>
            <tbody>
              {isPending ? <SkeletonRows cols={8} /> : data?.map((r) => (
                <tr key={r.employee.id} className="hover:bg-surface-2">
                  <Td><p className="font-medium">{r.employee.fullName}</p><p className="text-xs text-muted">{r.employee.employeeCode}{r.employee.departmentName ? ` · ${r.employee.departmentName}` : ''}</p></Td>
                  <Td className="text-right tabular-nums">{r.present}</Td>
                  <Td className="text-right tabular-nums">{r.halfDay}</Td>
                  <Td className={`text-right tabular-nums ${r.absent ? 'font-semibold text-danger' : ''}`}>{r.absent}</Td>
                  <Td className="text-right tabular-nums">{formatNumber(r.leave)}</Td>
                  <Td className="hidden text-right tabular-nums md:table-cell">{r.late}</Td>
                  <Td className="hidden text-right tabular-nums md:table-cell">{formatMinutes(r.workedMinutes)}</Td>
                  <Td><Button size="sm" variant="ghost" onClick={() => setViewing({ id: r.employee.id, label: r.employee.fullName })}>Days</Button></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {data?.length === 0 && <EmptyState icon={Users} title="No one in scope" description="People in your team or department will appear here." />}
      </Card>
      {viewing && (
        <div>
          <div className="mb-2 flex items-center justify-between"><h2 className="text-[15px] font-semibold">{viewing.label}</h2><Button size="sm" variant="ghost" onClick={() => setViewing(null)}>Close</Button></div>
          <DaysTable employeeId={viewing.id} allowCorrection={false} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Shifts (HR)
function ShiftDialog({ shift, onClose }: { shift: Shift | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({
    name: shift?.name ?? '', startTime: shift?.startTime ?? '09:00', endTime: shift?.endTime ?? '18:00', graceMinutes: String(shift?.graceMinutes ?? 10),
    halfDayMinutes: String(shift?.halfDayMinutes ?? 240), fullDayMinutes: String(shift?.fullDayMinutes ?? 480), isDefault: shift?.isDefault ?? false,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => {
      const body = { ...v, graceMinutes: Number(v.graceMinutes), halfDayMinutes: Number(v.halfDayMinutes), fullDayMinutes: Number(v.fullDayMinutes) };
      return shift ? api(`/api/attendance/shifts/${shift.id}`, { method: 'PATCH', body }) : api('/api/attendance/shifts', { method: 'POST', body });
    },
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['shifts'] }); await qc.invalidateQueries({ queryKey: ['attendance'] }); toast('success', shift ? 'Shift updated' : 'Shift added'); onClose(); },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError(errText(e)); },
  });
  const num = (k: 'graceMinutes' | 'halfDayMinutes' | 'fullDayMinutes', label: string, hint?: string) => (
    <Field label={label} required error={errors[k]} hint={hint}>{(p) => <Input {...p} type="number" min="0" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />}</Field>
  );
  return (
    <Dialog open onClose={onClose} title={shift ? `Edit ${shift.name}` : 'Add shift'} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="shift-form" loading={m.isPending}>Save</Button></>}>
      <form id="shift-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); m.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        <Field label="Name" required error={errors.name}>{(p) => <Input {...p} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Starts" required error={errors.startTime}>{(p) => <Input {...p} type="time" value={v.startTime} onChange={(e) => setV({ ...v, startTime: e.target.value })} />}</Field>
          <Field label="Ends" required error={errors.endTime}>{(p) => <Input {...p} type="time" value={v.endTime} onChange={(e) => setV({ ...v, endTime: e.target.value })} />}</Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          {num('graceMinutes', 'Grace (min)', 'Late after this')}
          {num('halfDayMinutes', 'Half day (min)', 'Minimum worked')}
          {num('fullDayMinutes', 'Full day (min)', 'Minimum worked')}
        </div>
        <Checkbox label="Default shift for employees without one" checked={v.isDefault} onChange={(e) => setV({ ...v, isDefault: e.target.checked })} />
      </form>
    </Dialog>
  );
}

function AssignDialog({ shifts, onClose }: { shifts: Shift[]; onClose: () => void }) {
  const toast = useToast();
  const [shiftId, setShiftId] = useState(shifts[0]?.id ?? '');
  const [picked, setPicked] = useState<{ id: string; label: string }[]>([]);
  const [current, setCurrent] = useState<{ id: string; label: string } | null>(null);
  const m = useMutation({
    mutationFn: () => api<{ updated: number }>('/api/attendance/shift-assignments', { method: 'PUT', body: { shiftId: shiftId || null, employeeIds: picked.map((p) => p.id) } }),
    onSuccess: (r) => { toast('success', `Shift assigned to ${r.updated} employee${r.updated === 1 ? '' : 's'}`); onClose(); },
    onError: (e) => toast('error', errText(e)),
  });
  return (
    <Dialog open onClose={onClose} title="Assign shift" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!picked.length} loading={m.isPending} onClick={() => m.mutate()}>Assign</Button></>}>
      <div className="space-y-4">
        <Field label="Shift">{(p) => (
          <Select {...p} value={shiftId} onChange={(e) => setShiftId(e.target.value)}>
            {shifts.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.startTime}–{s.endTime})</option>)}
            <option value="">Company default</option>
          </Select>)}
        </Field>
        <Field label="Add employee">{(p) => (
          <EmployeePicker id={p.id} value={current} onChange={(e) => { if (e && !picked.some((x) => x.id === e.id)) setPicked([...picked, e]); setCurrent(null); }} />)}
        </Field>
        {picked.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Selected employees">
            {picked.map((e) => (
              <li key={e.id} className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-1 text-xs">
                {e.label}
                <button type="button" aria-label={`Remove ${e.label}`} className="text-muted hover:text-ink" onClick={() => setPicked(picked.filter((x) => x.id !== e.id))}>×</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

function Shifts() {
  const { data, isPending, error } = useQuery({ queryKey: ['shifts'], queryFn: () => api<Shift[]>('/api/attendance/shifts') });
  const [editing, setEditing] = useState<Shift | null | 'new'>(null);
  const [assigning, setAssigning] = useState(false);
  return (
    <Card>
      <CardHeader title="Shifts" description="Shift timings decide late marks and whether a day counts as present or half day."
        actions={<>
          <Button size="sm" disabled={!data?.length} onClick={() => setAssigning(true)}>Assign</Button>
          <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add shift</Button>
        </>} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
        <Table caption="Shifts">
          <thead><tr><Th>Shift</Th><Th>Timing</Th><Th className="hidden md:table-cell">Grace</Th><Th className="hidden md:table-cell">Half / full day</Th><Th className="w-12"><span className="sr-only">Edit</span></Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={5} rows={2} /> : data?.map((s) => (
              <tr key={s.id}>
                <Td className="font-medium">{s.name} {s.isDefault && <Badge tone="info">Default</Badge>}</Td>
                <Td className="tabular-nums">{s.startTime} – {s.endTime}</Td>
                <Td className="hidden md:table-cell">{s.graceMinutes} min</Td>
                <Td className="hidden md:table-cell">{formatMinutes(s.halfDayMinutes)} / {formatMinutes(s.fullDayMinutes)}</Td>
                <Td><IconButton label={`Edit ${s.name}`} onClick={() => setEditing(s)}><Pencil className="size-4" /></IconButton></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {data?.length === 0 && <EmptyState icon={Timer} title="No shifts yet" description="Without a shift, standard rules apply: 09:00–18:00, 10 min grace, 4 h half day, 8 h full day." />}
      {editing && <ShiftDialog shift={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {assigning && data && <AssignDialog shifts={data} onClose={() => setAssigning(false)} />}
    </Card>
  );
}

// ---------------------------------------------------------------- Page
type AttTab = 'today' | 'corrections' | 'approvals' | 'team' | 'shifts';

export function AttendancePage() {
  const { can, me } = useAuth();
  const self = can('attendance.self') && !!me?.employeeId;
  const canApprove = can('attendance.approve') || can('attendance.manage');
  const pending = useQuery({
    queryKey: ['attendance', 'regularizations', 'approvals', 'count'],
    queryFn: () => api<Paginated<RegularizationItem>>(`/api/attendance/regularizations${qs({ view: 'approvals', pageSize: 1 })}`),
    enabled: canApprove,
  });
  const tabs: TabDef<AttTab>[] = [
    ...(self ? [{ id: 'today' as const, label: 'My attendance' }, { id: 'corrections' as const, label: 'My corrections' }] : []),
    ...(canApprove ? [{ id: 'approvals' as const, label: 'Approvals', count: pending.data?.total }] : []),
    ...(can('attendance.read') || canApprove ? [{ id: 'team' as const, label: 'Team' }] : []),
    ...(can('attendance.manage') ? [{ id: 'shifts' as const, label: 'Shifts' }] : []),
  ];
  const [tab, setTab] = useUrlTab(tabs, tabs[0]?.id ?? 'today');
  return (
    <>
      <PageHeader title="Attendance" description="Check-in, daily records, corrections and shifts" crumbs={[{ label: 'Home', to: '/' }, { label: 'Attendance' }]} />
      {tabs.length === 0 ? (
        <Card><EmptyState icon={Clock} title="Not linked to an employee record" description="Ask an administrator to link your sign-in to your employee record to record attendance." /></Card>
      ) : <>
        <Tabs tabs={tabs} active={tab} onChange={setTab} label="Attendance sections" />
        <TabPanel id={tab}>
          {tab === 'today' && <div className="space-y-4"><TodayCard /><DaysTable allowCorrection /></div>}
          {tab === 'corrections' && <Regularizations view="mine" />}
          {tab === 'approvals' && <Regularizations view="approvals" />}
          {tab === 'team' && <TeamSummary />}
          {tab === 'shifts' && <Shifts />}
        </TabPanel>
      </>}
    </>
  );
}
