import { Fragment, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, FileX, HandCoins, Plus, Printer, RefreshCw, Trash2 } from 'lucide-react';
import {
  formatPaise, SETTLEMENT_STATUS_LABELS,
  type LeaveType, type SalaryComponent, type SettlementCandidate, type SettlementDetail, type SettlementStatus, type SettlementSummary,
} from '@peopleos/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errText, useSubmit } from '../lib/forms';
import { formatDate, formatDateTime } from '../lib/format';
import { Button, IconButton } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { ConfirmDialog, Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';

const TONE: Record<SettlementStatus, 'neutral' | 'warning' | 'info' | 'success' | 'danger'> = {
  DRAFT: 'neutral', SUBMITTED: 'warning', APPROVED: 'info', PAID: 'success', CANCELLED: 'neutral',
};
export function SettlementStatusBadge({ status }: { status: SettlementStatus }) {
  return <Badge tone={TONE[status]}>{SETTLEMENT_STATUS_LABELS[status]}</Badge>;
}

type Encash = { on: boolean; leaveTypeIds: string[]; basisComponentIds: string[]; divisor: string };

/** Leave encashment is company policy, so the preparer picks the leave types, pay components and divisor. */
function EncashmentFields({ v, set, errors }: { v: Encash; set: (v: Encash) => void; errors: Record<string, string> }) {
  const types = useQuery({ queryKey: ['leave-types'], queryFn: () => api<LeaveType[]>('/api/leave/types') });
  const comps = useQuery({ queryKey: ['salary-components'], queryFn: () => api<SalaryComponent[]>('/api/salary-components') });
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  return (
    <fieldset className="space-y-3 rounded-md border border-line p-3">
      <legend className="px-1 text-[13px] font-medium">Leave encashment</legend>
      <Checkbox label="Encash leave balances in this settlement" checked={v.on} onChange={(e) => set({ ...v, on: e.target.checked })} />
      {v.on && (
        <>
          <div>
            <p className="mb-1 text-[13px] font-medium">Leave types to encash (balance for the exit year)</p>
            {errors['encashment.leaveTypeIds'] && <p className="text-xs text-danger" role="alert">{errors['encashment.leaveTypeIds']}</p>}
            <div className="grid gap-1 sm:grid-cols-2">{types.data?.filter((t) => t.isPaid).map((t) => (
              <Checkbox key={t.id} label={`${t.name} (${t.code})`} checked={v.leaveTypeIds.includes(t.id)} onChange={() => set({ ...v, leaveTypeIds: toggle(v.leaveTypeIds, t.id) })} />))}</div>
          </div>
          <div>
            <p className="mb-1 text-[13px] font-medium">Daily rate based on these monthly components</p>
            {errors['encashment.basisComponentIds'] && <p className="text-xs text-danger" role="alert">{errors['encashment.basisComponentIds']}</p>}
            <div className="grid gap-1 sm:grid-cols-2">{comps.data?.filter((c) => c.kind === 'EARNING' && c.isActive).map((c) => (
              <Checkbox key={c.id} label={c.name} checked={v.basisComponentIds.includes(c.id)} onChange={() => set({ ...v, basisComponentIds: toggle(v.basisComponentIds, c.id) })} />))}</div>
          </div>
          <Field label="Divide the monthly amount by (days)" required error={errors['encashment.divisor']} hint="As your leave policy states" className="max-w-xs">
            {(p) => <Input {...p} inputMode="numeric" value={v.divisor} onChange={(e) => set({ ...v, divisor: e.target.value })} />}
          </Field>
        </>
      )}
    </fieldset>
  );
}
const encashBody = (e: Encash) => (e.on ? { leaveTypeIds: e.leaveTypeIds, basisComponentIds: e.basisComponentIds, divisor: e.divisor } : null);

function NewSettlementDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const cands = useQuery({ queryKey: ['settlement-candidates'], queryFn: () => api<SettlementCandidate[]>('/api/settlements/candidates') });
  const [employeeId, setEmployeeId] = useState('');
  const [enc, setEnc] = useState<Encash>({ on: false, leaveTypeIds: [], basisComponentIds: [], divisor: '' });
  const [notes, setNotes] = useState('');
  const m = useSubmit(() => api<{ id: string }>('/api/settlements', { method: 'POST', body: { employeeId, encashment: encashBody(enc), notes } }),
    (r) => { toast('success', 'Settlement drafted'); navigate(`/payroll/settlements/${r.id}`); });
  return (
    <Dialog open onClose={onClose} size="lg" title="New full-and-final settlement"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="fnf-form" loading={m.isPending}>Draft statement</Button></>}>
      <form id="fnf-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        <Field label="Employee" required error={m.errors.employeeId} hint="People with a recorded last working day and no settlement yet">{(p) => (
          <Select {...p} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="">{cands.isPending ? 'Loading…' : cands.data?.length ? 'Choose…' : 'Nobody is waiting for a settlement'}</option>
            {cands.data?.map((c) => <option key={c.id} value={c.id}>{c.fullName} · {c.employeeCode} · last day {formatDate(c.exitDate)}</option>)}
          </Select>)}
        </Field>
        <EncashmentFields v={enc} set={setEnc} errors={m.errors} />
        <Field label="Notes" error={m.errors.notes}>{(p) => <Textarea {...p} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
        <p className="text-xs text-muted">Salary for the exit month (if no payroll run covers it) and encashment are computed. Gratuity, notice pay, bonus, loans and tax are added as lines after you check eligibility.</p>
      </form>
    </Dialog>
  );
}

export function SettlementsList() {
  const { can } = useAuth();
  const [creating, setCreating] = useState(false);
  const { data, isPending, error } = useQuery({ queryKey: ['settlements'], queryFn: () => api<SettlementSummary[]>('/api/settlements') });
  return (
    <Card>
      <CardHeader title="Full-and-final settlements" description="Draft → submitted → approved by someone else → marked paid. PeopleOS does not transfer money."
        actions={can('payroll.run') && <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>New settlement</Button>} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
        <Table caption="Settlements">
          <thead><tr><Th>Employee</Th><Th className="hidden sm:table-cell">Last working day</Th><Th>Status</Th><Th className="text-right">Net</Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={4} rows={2} /> : data?.map((s) => (
              <tr key={s.id} className="hover:bg-surface-2">
                <Td><Link to={`/payroll/settlements/${s.id}`} className="font-medium text-ink underline-offset-2 hover:underline">{s.employee.fullName}</Link><p className="text-xs text-muted">{s.employee.employeeCode}</p></Td>
                <Td className="hidden sm:table-cell">{formatDate(s.lastWorkingDay)}</Td>
                <Td><SettlementStatusBadge status={s.status} /></Td>
                <Td className={`text-right tabular-nums ${s.net < 0 ? 'text-danger' : ''}`}>{formatPaise(s.net)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {data?.length === 0 && <EmptyState icon={HandCoins} title="No settlements" description="Record a leaver's last working day in Onboarding & exits, then draft their statement here." />}
      {creating && <NewSettlementDialog onClose={() => setCreating(false)} />}
    </Card>
  );
}

function describeBasis(b: Record<string, unknown>) {
  if (b.method === 'basis monthly × balance days ÷ divisor') return `${formatPaise(Number(b.basisMonthly))} × ${String(b.balanceDays)} days ÷ ${String(b.divisor)} (${(b.components as string[]).join(', ')})`;
  if (b.payableDays !== undefined) return `${formatPaise(Number(b.monthly))} × ${String(b.payableDays)} ÷ ${String(b.daysInPeriod)} days${Number(b.lopDays) ? `, ${String(b.lopDays)} unpaid` : ''}`;
  if (b.method === 'entered by payroll') return b.note ? String(b.note) : 'Entered by payroll';
  return typeof b.method === 'string' ? b.method : '';
}

export function StatementBody({ s }: { s: SettlementDetail }) {
  const section = (kind: 'EARNING' | 'DEDUCTION') => s.lines.filter((l) => l.kind === kind);
  return (
    <Table caption="Settlement statement">
      <thead><tr><Th>Item</Th><Th className="hidden md:table-cell">How it was worked out</Th><Th className="text-right">Amount</Th></tr></thead>
      <tbody>
        {(['EARNING', 'DEDUCTION'] as const).map((k) => (
          <Fragment key={k}>
            <tr className="bg-surface-2"><Td className="text-xs font-semibold uppercase tracking-wide text-muted">{k === 'EARNING' ? 'Payable' : 'Recoverable'}</Td><Td className="hidden md:table-cell" /><Td /></tr>
            {section(k).map((l) => (
              <tr key={l.id}>
                <Td>{l.label}{l.source === 'MANUAL' && <span className="ml-2"><Badge>Manual</Badge></span>}<p className="text-xs text-muted md:hidden">{describeBasis(l.basis)}</p></Td>
                <Td className="hidden text-xs text-muted md:table-cell">{describeBasis(l.basis)}</Td>
                <Td className="text-right tabular-nums">{formatPaise(l.amount)}</Td>
              </tr>
            ))}
            {section(k).length === 0 && <tr><Td className="text-muted">None</Td><Td className="hidden md:table-cell" /><Td /></tr>}
          </Fragment>
        ))}
        <tr className="font-medium"><Td>Total payable</Td><Td className="hidden md:table-cell" /><Td className="text-right tabular-nums">{formatPaise(s.earnings)}</Td></tr>
        <tr className="font-medium"><Td>Total recoverable</Td><Td className="hidden md:table-cell" /><Td className="text-right tabular-nums">{formatPaise(s.deductions)}</Td></tr>
        <tr className="text-base font-semibold"><Td>{s.net < 0 ? 'Net recoverable from employee' : 'Net payable to employee'}</Td><Td className="hidden md:table-cell" /><Td className="text-right tabular-nums">{formatPaise(Math.abs(s.net))}</Td></tr>
      </tbody>
    </Table>
  );
}

export function SettlementPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: s, isPending, error } = useQuery({ queryKey: ['settlement', id], queryFn: () => api<SettlementDetail>(`/api/settlements/${id}`) });
  const [dialog, setDialog] = useState<null | 'line' | 'inputs' | 'return' | 'paid' | 'cancel' | 'submit' | 'approve'>(null);
  const [line, setLine] = useState({ kind: 'EARNING', code: '', label: '', amount: '', note: '' });
  const [text, setText] = useState('');
  const [enc, setEnc] = useState<Encash | null>(null);
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ['settlement', id] }); await qc.invalidateQueries({ queryKey: ['settlements'] }); };
  const close = () => { setDialog(null); setText(''); };
  const act = useSubmit((a: { path: string; body?: unknown; method?: string }) => api(`/api/settlements/${id}/${a.path}`, { method: a.method ?? 'POST', body: a.body ?? {} }),
    async (_r, a) => {
      await refresh();
      toast('success', ({ submit: 'Submitted for approval', approve: 'Settlement approved', return: 'Returned to draft', paid: 'Marked as paid', cancel: 'Settlement cancelled', lines: 'Line added', inputs: 'Recalculated' } as Record<string, string>)[a.path.split('/')[0]!] ?? 'Line removed');
      close();
      if (a.path === 'lines') setLine({ kind: 'EARNING', code: '', label: '', amount: '', note: '' });
    });

  if (error) return <Card><EmptyState icon={FileX} title="Settlement not available" description={errText(error)} action={<Button onClick={() => navigate('/payroll?tab=settlements')}>Back</Button>} /></Card>;
  if (isPending) return <div className="space-y-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-64" /></div>;
  const openInputs = () => {
    const e = s.inputs.encashment;
    setEnc({ on: !!e, leaveTypeIds: e?.leaveTypeIds ?? [], basisComponentIds: e?.basisComponentIds ?? [], divisor: e ? String(e.divisor) : '' });
    setDialog('inputs');
  };

  return (
    <>
      <PageHeader title={`Settlement · ${s.employee.fullName}`} description={`${s.employee.employeeCode} · last working day ${formatDate(s.lastWorkingDay)}`}
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Payroll', to: '/payroll' }, { label: 'Settlements', to: '/payroll?tab=settlements' }, { label: s.employee.fullName }]}
        actions={<Button icon={<Printer className="size-4" />} onClick={() => window.print()}>Print</Button>} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-4">
          {s.returnNote && s.status === 'DRAFT' && <Alert title="Returned by the approver">{s.returnNote}</Alert>}
          {s.cancelReason && <Alert title="Cancelled">{s.cancelReason}</Alert>}
          {s.warnings.length > 0 && (s.status === 'DRAFT' || s.status === 'SUBMITTED') && (
            <Card className="print:hidden">
              <CardHeader title={<span className="inline-flex items-center gap-2"><AlertTriangle className="size-4 text-warning" aria-hidden />Check before submitting</span>} />
              <ul className="list-disc space-y-1 py-3 pl-9 pr-4 text-sm text-muted">{s.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </Card>
          )}
          <Card>
            <CardHeader title="Statement" actions={s.canEdit && <div className="flex gap-1 print:hidden">
              <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} onClick={openInputs}>Recalculate</Button>
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDialog('line')}>Add line</Button></div>} />
            <StatementBody s={s} />
            {s.canEdit && s.lines.some((l) => l.source === 'MANUAL') && (
              <div className="flex flex-wrap gap-2 border-t border-line p-3 text-xs print:hidden">
                {s.lines.filter((l) => l.source === 'MANUAL').map((l) => (
                  <span key={l.id} className="inline-flex items-center gap-1 rounded-full border border-line py-0.5 pl-2.5 pr-1">{l.label}
                    <IconButton label={`Remove ${l.label}`} onClick={() => act.mutate({ path: `lines/${l.id}`, method: 'DELETE' })}><Trash2 className="size-3.5" /></IconButton></span>
                ))}
              </div>
            )}
          </Card>
          {s.notes && <Card><CardHeader title="Notes" /><p className="whitespace-pre-wrap p-4 text-sm">{s.notes}</p></Card>}
        </div>
        <div className="space-y-4 print:hidden">
          <Card>
            <CardHeader title="Status" actions={<SettlementStatusBadge status={s.status} />} />
            <dl className="space-y-2 p-4 text-sm">
              {([['Prepared by', s.preparedBy, null], ['Submitted', s.submittedBy, s.submittedAt], ['Approved', s.approvedBy, s.approvedAt], ['Marked paid', s.paidBy, s.paidAt]] as const)
                .filter(([, who]) => who).map(([label, who, at]) => (
                  <div key={label}><dt className="text-xs text-muted">{label}</dt><dd>{who}{at && <span className="text-muted"> · {formatDateTime(at)}</span>}</dd></div>
                ))}
              {s.paymentReference && <div><dt className="text-xs text-muted">Payment reference</dt><dd>{s.paymentReference}</dd></div>}
            </dl>
            {act.error && !dialog && <div className="px-4 pb-3"><Alert>{act.error}</Alert></div>}
            {(s.canEdit || s.canApprove || ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(s.status)) && <div className="flex flex-wrap gap-2 border-t border-line p-4">
              {s.canEdit && <Button size="sm" variant="primary" onClick={() => setDialog('submit')}>Submit for approval</Button>}
              {s.canApprove && <Button size="sm" variant="primary" onClick={() => setDialog('approve')}>Approve</Button>}
              {s.canApprove && <Button size="sm" onClick={() => setDialog('return')}>Return</Button>}
              {s.status === 'APPROVED' && <Button size="sm" variant="primary" onClick={() => setDialog('paid')}>Mark as paid</Button>}
              {(s.status === 'DRAFT' || s.status === 'SUBMITTED') && <Button size="sm" variant="ghost" onClick={() => setDialog('cancel')}>Cancel</Button>}
            </div>}
          </Card>
        </div>
      </div>

      <ConfirmDialog open={dialog === 'submit'} onCancel={close} loading={act.isPending} onConfirm={() => act.mutate({ path: 'submit' })} confirmLabel="Submit"
        title="Submit for approval?" message="A payroll approver other than you will review the statement. It cannot be edited unless it is returned." />
      <ConfirmDialog open={dialog === 'approve'} onCancel={close} loading={act.isPending} onConfirm={() => act.mutate({ path: 'approve' })} confirmLabel="Approve"
        title={`Approve ${formatPaise(Math.abs(s.net))} ${s.net < 0 ? 'recoverable' : 'payable'}?`} message="After approval the statement can never change. The employee can see it in PeopleOS. No money is transferred." />
      <Dialog open={dialog === 'line'} onClose={close} title="Add a line"
        footer={<><Button onClick={close}>Cancel</Button><Button variant="primary" type="submit" form="line-form" loading={act.isPending}>Add</Button></>}>
        <form id="line-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); act.mutate({ path: 'lines', body: line }); }}>
          {act.error && <Alert>{act.error}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Type">{(p) => <Select {...p} value={line.kind} onChange={(e) => setLine({ ...line, kind: e.target.value })}><option value="EARNING">Payable to employee</option><option value="DEDUCTION">Recoverable from employee</option></Select>}</Field>
            <Field label="Code" required error={act.errors.code} hint="e.g. GRATUITY, NOTICE, TDS">{(p) => <Input {...p} value={line.code} onChange={(e) => setLine({ ...line, code: e.target.value })} />}</Field>
          </div>
          <Field label="Description" required error={act.errors.label}>{(p) => <Input {...p} value={line.label} onChange={(e) => setLine({ ...line, label: e.target.value })} />}</Field>
          <Field label="Amount (₹)" required error={act.errors.amount}>{(p) => <Input {...p} inputMode="decimal" value={line.amount} onChange={(e) => setLine({ ...line, amount: e.target.value })} />}</Field>
          <Field label="How it was worked out" error={act.errors.note} hint="Shown on the statement">{(p) => <Textarea {...p} value={line.note} onChange={(e) => setLine({ ...line, note: e.target.value })} />}</Field>
        </form>
      </Dialog>
      {dialog === 'inputs' && enc && (
        <Dialog open onClose={close} size="lg" title="Recalculate" description="Computed lines are replaced; manual lines are kept."
          footer={<><Button onClick={close}>Cancel</Button><Button variant="primary" loading={act.isPending} onClick={() => act.mutate({ path: 'inputs', method: 'PUT', body: { encashment: encashBody(enc) } })}>Recalculate</Button></>}>
          <div className="space-y-4">{act.error && <Alert>{act.error}</Alert>}<EncashmentFields v={enc} set={setEnc} errors={act.errors} /></div>
        </Dialog>
      )}
      {(['return', 'paid', 'cancel'] as const).map((k) => (
        <Dialog key={k} open={dialog === k} onClose={close} size="sm" title={{ return: 'Return to draft', paid: 'Mark as paid', cancel: 'Cancel settlement' }[k]}
          footer={<><Button onClick={close}>Back</Button><Button variant={k === 'cancel' ? 'danger' : 'primary'} disabled={!text.trim()} loading={act.isPending}
            onClick={() => act.mutate({ path: k, body: k === 'paid' ? { paymentReference: text } : k === 'return' ? { note: text } : { reason: text } })}>{{ return: 'Return', paid: 'Mark paid', cancel: 'Cancel settlement' }[k]}</Button></>}>
          <div className="space-y-3">
            {act.error && <Alert>{act.error}</Alert>}
            {k === 'paid' && <p className="text-sm text-muted">Record the bank or payment reference for the transfer made outside PeopleOS.</p>}
            <Field label={{ return: 'What needs fixing', paid: 'Payment reference', cancel: 'Reason' }[k]} required>{(p) => <Input {...p} value={text} onChange={(e) => setText(e.target.value)} />}</Field>
          </div>
        </Dialog>
      ))}
    </>
  );
}

/** Employee self-service: their own approved statement. */
export function MySettlement({ s }: { s: SettlementDetail }) {
  return (
    <Card>
      <CardHeader title="Full-and-final settlement" description={`Last working day ${formatDate(s.lastWorkingDay)}${s.approvedAt ? ` · approved ${formatDateTime(s.approvedAt)}` : ''}`}
        actions={<div className="flex items-center gap-2"><SettlementStatusBadge status={s.status} /><Button size="sm" icon={<Printer className="size-4" />} onClick={() => window.print()}>Print</Button></div>} />
      <StatementBody s={s} />
      {s.paymentReference && <p className="p-4 text-sm text-muted">Payment reference: {s.paymentReference}</p>}
    </Card>
  );
}
