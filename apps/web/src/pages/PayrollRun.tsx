import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Calculator, CheckCircle2, Download, FileX, Lock, Plus, RotateCcw, Trash2, Users } from 'lucide-react';
import { formatPaise, type PayrollLine, type PayrollRunDetail, type PayrollRunEmployee } from '@peopleos/shared';
import { api, ApiError } from '../lib/api';
import { formatDateTime, formatNumber } from '../lib/format';
import { EmployeePicker } from '../components/EmployeePicker';
import { Button, IconButton } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { ConfirmDialog, Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Field, Input, Select, Textarea } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { Table, Td, Th } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';
import { TdsSuggestionsDialog } from './IncomeTax';
import { periodLabel, RunStatus } from './Payroll';

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
const STEPS = [['DRAFT', 'Draft'], ['CALCULATED', 'Calculated'], ['APPROVED', 'Approved'], ['LOCKED', 'Locked']] as const;

function describeBasis(b: Record<string, unknown>): string {
  if (b.method === 'one-time adjustment') return `One-time adjustment${b.note ? ` — ${b.note as string}` : ''}`;
  if (typeof b.payableDays === 'number') return `${formatPaise(b.monthly as number)} × ${b.payableDays} ÷ ${b.daysInPeriod} days`;
  if (b.method === 'fixed (not prorated)' || b.method === 'fixed') return `Fixed ${formatPaise(b.monthly as number)}`;
  if (typeof b.rateBp === 'number') {
    const base = (b.base ?? b.gross) as number;
    return `${(b.rateBp as number) / 100}% of ${formatPaise(base)}${b.wageCeiling ? ` (capped at ${formatPaise(b.wageCeiling as number)})` : ''}${b.verified ? '' : ' · unverified rule'}`;
  }
  if ('slabUpTo' in b) return `Slab for gross ${formatPaise(b.gross as number)}${b.verified ? '' : ' · unverified rule'}`;
  return '';
}

function LinesDialog({ runId, row, onClose }: { runId: string; row: PayrollRunEmployee; onClose: () => void }) {
  const { data, isPending, error } = useQuery({ queryKey: ['payroll-lines', runId, row.id], queryFn: () => api<PayrollLine[]>(`/api/payroll/runs/${runId}/employees/${row.id}/lines`) });
  const group = (k: PayrollLine['kind']) => data?.filter((l) => l.kind === k) ?? [];
  return (
    <Dialog open onClose={onClose} size="lg" title={`${row.employee.fullName} · ${row.employee.employeeCode}`}
      description={`Payable ${row.payableDays} of ${row.daysInPeriod} days${row.lopDays ? ` · ${row.lopDays} loss-of-pay` : ''}${row.employedDays < row.daysInPeriod ? ` · employed ${row.employedDays} days` : ''}`}
      footer={<Button onClick={onClose}>Close</Button>}>
      {error ? <Alert>{errText(error)}</Alert> : isPending ? <Skeleton className="h-48" /> : (
        <div className="space-y-4">
          {row.warnings.length > 0 && <Alert tone="info">{row.warnings.join(' ')}</Alert>}
          {(['EARNING', 'DEDUCTION', 'EMPLOYER'] as const).map((k) => group(k).length > 0 && (
            <div key={k}>
              <h3 className="mb-1 text-[13px] font-semibold text-muted">{k === 'EARNING' ? 'Earnings' : k === 'DEDUCTION' ? 'Deductions' : 'Employer contributions (not deducted)'}</h3>
              <Table caption={k}>
                <tbody>
                  {group(k).map((l) => (
                    <tr key={l.seq}>
                      <Td><p>{l.label}</p><p className="text-xs text-muted">{describeBasis(l.basis)}</p></Td>
                      <Td className="w-36 text-right tabular-nums">{formatPaise(l.amount)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          ))}
          <dl className="grid grid-cols-3 gap-3 rounded-[var(--radius-control)] bg-surface-2 p-3 text-sm">
            <div><dt className="text-xs text-muted">Gross</dt><dd className="font-semibold tabular-nums">{formatPaise(row.gross)}</dd></div>
            <div><dt className="text-xs text-muted">Deductions</dt><dd className="font-semibold tabular-nums">{formatPaise(row.deductions)}</dd></div>
            <div><dt className="text-xs text-muted">Net pay</dt><dd className="font-semibold tabular-nums">{formatPaise(row.net)}</dd></div>
          </dl>
        </div>
      )}
    </Dialog>
  );
}

function AdjustmentDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [emp, setEmp] = useState<{ id: string; label: string } | null>(null);
  const [v, setV] = useState({ kind: 'DEDUCTION', code: 'TDS', label: 'Income tax (TDS)', amount: '', note: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api(`/api/payroll/runs/${runId}/adjustments`, { method: 'POST', body: { ...v, employeeId: emp?.id } }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['payroll-run', runId] }); toast('success', 'Adjustment added — recalculate the run'); onClose(); },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError(errText(e)); },
  });
  const preset = (kind: string, code: string, label: string) => setV({ ...v, kind, code, label });
  return (
    <Dialog open onClose={onClose} title="Add one-time adjustment" description="For this run only — e.g. TDS, bonus, reimbursement or recovery."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="adj-form" loading={m.isPending} disabled={!emp}>Add</Button></>}>
      <form id="adj-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); m.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        <Field label="Employee" required error={errors.employeeId}>{(p) => <EmployeePicker id={p.id} value={emp} onChange={setEmp} />}</Field>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Common adjustments">
          <Button size="sm" variant="ghost" onClick={() => preset('DEDUCTION', 'TDS', 'Income tax (TDS)')}>TDS</Button>
          <Button size="sm" variant="ghost" onClick={() => preset('EARNING', 'BONUS', 'Bonus')}>Bonus</Button>
          <Button size="sm" variant="ghost" onClick={() => preset('EARNING', 'ARREARS', 'Arrears')}>Arrears</Button>
          <Button size="sm" variant="ghost" onClick={() => preset('DEDUCTION', 'RECOVERY', 'Recovery')}>Recovery</Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Type" error={errors.kind}>{(p) => (
            <Select {...p} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}><option value="EARNING">Earning</option><option value="DEDUCTION">Deduction</option></Select>)}
          </Field>
          <Field label="Code" required error={errors.code}>{(p) => <Input {...p} value={v.code} maxLength={16} onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase() })} />}</Field>
          <Field label="Amount (₹)" required error={errors.amount}>{(p) => <Input {...p} inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} />}</Field>
        </div>
        <Field label="Label on payslip" required error={errors.label}>{(p) => <Input {...p} value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} />}</Field>
        <Field label="Note" error={errors.note}>{(p) => <Textarea {...p} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

export function PayrollRunPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isPending, error } = useQuery({ queryKey: ['payroll-run', id], queryFn: () => api<PayrollRunDetail>(`/api/payroll/runs/${id}`) });
  const [viewing, setViewing] = useState<PayrollRunEmployee | null>(null);
  const [adding, setAdding] = useState(false);
  const [tds, setTds] = useState(false);
  const [confirm, setConfirm] = useState<null | 'approve' | 'lock' | 'cancel'>(null);
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState('');
  const [search, setSearch] = useState('');

  const action = useMutation({
    mutationFn: (a: { path: string; body?: unknown }) => api(`/api/payroll/runs/${id}/${a.path}`, { method: 'POST', body: a.body ?? {} }),
    onSuccess: async (_r, a) => {
      await qc.invalidateQueries({ queryKey: ['payroll-run', id] });
      await qc.invalidateQueries({ queryKey: ['payroll-runs'] });
      toast('success', { calculate: 'Payroll calculated', approve: 'Payroll approved', lock: 'Payroll locked and payslips published', reopen: 'Run reopened as draft', cancel: 'Run cancelled' }[a.path] ?? 'Done');
      setConfirm(null); setReopening(false); setReason('');
    },
    onError: (e) => { toast('error', errText(e)); setConfirm(null); },
  });
  const removeAdj = useMutation({
    mutationFn: (adjId: string) => api(`/api/payroll/runs/${id}/adjustments/${adjId}`, { method: 'DELETE' }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['payroll-run', id] }); toast('success', 'Adjustment removed — recalculate the run'); },
    onError: (e) => toast('error', errText(e)),
  });

  if (error) return <Card><EmptyState icon={FileX} title="Payroll run not available" description={errText(error)} action={<Button onClick={() => navigate('/payroll')}>Back to payroll</Button>} /></Card>;
  if (isPending) return <div className="space-y-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-24" /><Skeleton className="h-64" /></div>;
  const { run, employees, adjustments, canRun, canApprove } = data;
  const editable = run.status === 'DRAFT' || run.status === 'CALCULATED';
  const stepIdx = STEPS.findIndex(([s]) => s === run.status);
  const blockedByRules = run.usesUnverifiedRules && !data.isDemoCompany;
  const q = search.trim().toLowerCase();
  const shown = q ? employees.filter((e) => `${e.employee.fullName} ${e.employee.employeeCode}`.toLowerCase().includes(q)) : employees;

  return (
    <>
      <PageHeader title={`Payroll · ${periodLabel(run.period)}`}
        description={<>{run.lopSource === 'ATTENDANCE' ? 'Loss of pay from attendance and unpaid leave' : 'Loss of pay from unpaid leave only'}</>}
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Payroll', to: '/payroll' }, { label: periodLabel(run.period) }]}
        actions={<>
          {run.status !== 'DRAFT' && run.status !== 'CANCELLED' && <a href={`/api/payroll/runs/${id}/register.csv`} download className="inline-flex h-9 items-center gap-2 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm hover:bg-surface-2"><Download className="size-4" aria-hidden />Register CSV</a>}
          {canApprove && (run.status === 'APPROVED' || run.status === 'LOCKED') && <a href={`/api/payroll/runs/${id}/bank.csv`} download className="inline-flex h-9 items-center gap-2 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm hover:bg-surface-2"><Download className="size-4" aria-hidden />Bank file</a>}
          {canRun && editable && <Button variant={run.status === 'DRAFT' ? 'primary' : 'secondary'} icon={<Calculator className="size-4" />} loading={action.isPending && action.variables?.path === 'calculate'} onClick={() => action.mutate({ path: 'calculate' })}>{run.status === 'DRAFT' ? 'Calculate' : 'Recalculate'}</Button>}
          {canApprove && run.status === 'CALCULATED' && <Button variant="primary" icon={<CheckCircle2 className="size-4" />} disabled={blockedByRules} onClick={() => setConfirm('approve')}>Approve</Button>}
          {canApprove && run.status === 'APPROVED' && <Button variant="primary" icon={<Lock className="size-4" />} onClick={() => setConfirm('lock')}>Lock &amp; publish</Button>}
        </>} />

      <Card className="mb-4">
        <div className="flex flex-wrap items-center justify-between gap-4 p-4">
          {run.status === 'CANCELLED' ? <RunStatus status="CANCELLED" /> : (
            <ol className="flex flex-wrap items-center gap-2 text-[13px]" aria-label="Run progress">
              {STEPS.map(([s, label], i) => (
                <li key={s} className="flex items-center gap-2" aria-current={i === stepIdx ? 'step' : undefined}>
                  <span className={`flex size-6 items-center justify-center rounded-full text-[11px] font-semibold ${i < stepIdx ? 'bg-success text-white' : i === stepIdx ? 'bg-primary text-on-primary' : 'border border-line-strong text-muted'}`}>{i < stepIdx ? '✓' : i + 1}</span>
                  <span className={i === stepIdx ? 'font-semibold text-ink' : 'text-muted'}>{label}</span>
                  {i < STEPS.length - 1 && <span className="mx-1 h-px w-6 bg-line-strong" aria-hidden />}
                </li>
              ))}
            </ol>
          )}
          <div className="flex flex-wrap gap-2 text-xs text-muted">
            {run.calculatedAt && <span>Calculated by {run.calculatedBy}, {formatDateTime(run.calculatedAt)}</span>}
            {run.approvedAt && <span>· Approved by {run.approvedBy}</span>}
            {run.lockedAt && <span>· Locked by {run.lockedBy}</span>}
          </div>
        </div>
        {run.status !== 'DRAFT' && run.status !== 'CANCELLED' && (
          <dl className="grid grid-cols-2 gap-px border-t border-line bg-line md:grid-cols-5">
            {([['Employees', formatNumber(run.employeeCount)], ['Gross', formatPaise(run.gross)], ['Deductions', formatPaise(run.deductions)], ['Net pay', formatPaise(run.net)], ['Employer contributions', formatPaise(run.employer)]] as const).map(([l, v]) => (
              <div key={l} className="bg-surface p-4"><dt className="text-[13px] text-muted">{l}</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{v}</dd></div>
            ))}
          </dl>
        )}
      </Card>

      {data.isDemoCompany && run.usesUnverifiedRules && <div className="mb-4"><Alert tone="info" title="Demo company">This run uses sample statutory rules that are not verified. Approval is allowed here only because this is a demo company; amounts are illustrative and must not be paid.</Alert></div>}
      {blockedByRules && run.status === 'CALCULATED' && <div className="mb-4"><Alert title="Approval blocked">This run uses statutory rules that are not verified. Verify them under Payroll → Statutory rules, then recalculate.</Alert></div>}
      {run.warnings.length > 0 && (
        <Card className="mb-4">
          <CardHeader title={<span className="inline-flex items-center gap-2"><AlertTriangle className="size-4 text-warning" aria-hidden />{run.status === 'CALCULATED' ? 'Review before approving' : 'Notes from the calculation'}</span>} />
          <ul className="list-disc space-y-1 py-3 pl-9 pr-4 text-sm">{run.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </Card>
      )}

      <div className="grid gap-4 xl:grid-cols-[1fr_22rem]">
        <Card>
          <CardHeader title="Employees" description={run.status === 'DRAFT' ? 'Calculate the run to see pay for each employee.' : 'Select a row to see the calculation ledger.'}
            actions={employees.length > 8 && <Input aria-label="Search employees in this run" placeholder="Search…" className="w-48" value={search} onChange={(e) => setSearch(e.target.value)} />} />
          {employees.length === 0 ? <EmptyState icon={Users} title={run.status === 'DRAFT' ? 'Not calculated yet' : 'Nobody in this run'} description={run.status === 'DRAFT' ? undefined : 'Only employees with a compensation record are included.'} /> : (
            <Table caption="Employees in this payroll run">
              <thead><tr><Th>Employee</Th><Th className="text-right">Payable days</Th><Th className="hidden text-right md:table-cell">Gross</Th><Th className="hidden text-right md:table-cell">Deductions</Th><Th className="text-right">Net pay</Th></tr></thead>
              <tbody>
                {shown.map((e) => (
                  <tr key={e.id} className="cursor-pointer hover:bg-surface-2" onClick={() => setViewing(e)}>
                    <Td>
                      <button type="button" className="text-left font-medium text-ink underline-offset-2 hover:underline" onClick={(ev) => { ev.stopPropagation(); setViewing(e); }}>{e.employee.fullName}</button>
                      <p className="text-xs text-muted">{e.employee.employeeCode}{e.employee.departmentName ? ` · ${e.employee.departmentName}` : ''}{e.warnings.length ? ' · ' : ''}{e.warnings.length > 0 && <span className="text-warning">{e.warnings.length} note{e.warnings.length > 1 ? 's' : ''}</span>}</p>
                    </Td>
                    <Td className="text-right tabular-nums">{e.payableDays}<span className="text-muted">/{e.daysInPeriod}</span>{e.lopDays > 0 && <p className="text-xs text-danger">{e.lopDays} LOP</p>}</Td>
                    <Td className="hidden text-right tabular-nums md:table-cell">{formatPaise(e.gross)}</Td>
                    <Td className="hidden text-right tabular-nums md:table-cell">{formatPaise(e.deductions)}</Td>
                    <Td className={`text-right font-medium tabular-nums ${e.net < 0 ? 'text-danger' : ''}`}>{formatPaise(e.net)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
        <div className="space-y-4">
          <Card>
            <CardHeader title="Adjustments" description="One-time earnings and deductions" actions={canRun && editable && <div className="flex gap-1"><Button size="sm" variant="ghost" icon={<Calculator className="size-4" />} onClick={() => setTds(true)}>TDS</Button><Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add</Button></div>} />
            {adjustments.length === 0 ? <p className="p-4 text-sm text-muted">None. Use adjustments for bonuses, arrears or recoveries; TDS can come from the worksheet.</p> : (
              <ul className="divide-y divide-line">
                {adjustments.map((a) => (
                  <li key={a.id} className="flex items-start gap-2 px-4 py-2.5 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{a.label} <Badge tone={a.kind === 'EARNING' ? 'success' : 'neutral'}>{a.kind === 'EARNING' ? 'Earning' : 'Deduction'}</Badge></p>
                      <p className="truncate text-xs text-muted">{a.employee.fullName} · {a.employee.employeeCode}</p>
                    </div>
                    <span className="tabular-nums">{formatPaise(a.amount)}</span>
                    {canRun && editable && <IconButton label={`Remove ${a.label} for ${a.employee.fullName}`} onClick={() => removeAdj.mutate(a.id)}><Trash2 className="size-4" /></IconButton>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {(canApprove && (run.status === 'CALCULATED' || run.status === 'APPROVED')) || (canRun && editable) ? (
            <Card>
              <CardHeader title="Other actions" />
              <div className="flex flex-wrap gap-2 p-4">
                {canApprove && (run.status === 'CALCULATED' || run.status === 'APPROVED') && <Button size="sm" icon={<RotateCcw className="size-4" />} onClick={() => setReopening(true)}>Reopen as draft</Button>}
                {canRun && editable && <Button size="sm" variant="ghost" onClick={() => setConfirm('cancel')}>Cancel run</Button>}
              </div>
            </Card>
          ) : null}
        </div>
      </div>

      {viewing && <LinesDialog runId={id} row={viewing} onClose={() => setViewing(null)} />}
      {adding && <AdjustmentDialog runId={id} onClose={() => setAdding(false)} />}
      {tds && <TdsSuggestionsDialog runId={id} period={run.period} onClose={() => setTds(false)} />}
      <ConfirmDialog open={confirm === 'approve'} onCancel={() => setConfirm(null)} onConfirm={() => action.mutate({ path: 'approve' })} loading={action.isPending}
        title={`Approve payroll for ${periodLabel(run.period)}?`} confirmLabel="Approve"
        message={<>Net pay of {formatPaise(run.net)} for {run.employeeCount} employees. After approval the calculation cannot change unless the run is reopened (which is audited).</>} />
      <ConfirmDialog open={confirm === 'lock'} onCancel={() => setConfirm(null)} onConfirm={() => action.mutate({ path: 'lock' })} loading={action.isPending}
        title="Lock and publish payslips?" confirmLabel="Lock payroll"
        message="Locking is permanent: the run can never be changed or reopened. Employees will see their payslips in PeopleOS (no email is sent). No money is transferred by PeopleOS." />
      <ConfirmDialog open={confirm === 'cancel'} onCancel={() => setConfirm(null)} onConfirm={() => action.mutate({ path: 'cancel' })} loading={action.isPending} danger
        title="Cancel this payroll run?" confirmLabel="Cancel run" message="The run is kept for the record but cannot be used. You can start a new run for the same month." />
      <Dialog open={reopening} onClose={() => setReopening(false)} size="sm" title="Reopen as draft" footer={
        <><Button onClick={() => setReopening(false)}>Cancel</Button><Button variant="primary" disabled={!reason.trim()} loading={action.isPending} onClick={() => action.mutate({ path: 'reopen', body: { reason } })}>Reopen</Button></>}>
        <Field label="Reason" required hint="Recorded in the audit log">{(p) => <Textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />}</Field>
      </Dialog>
    </>
  );
}
