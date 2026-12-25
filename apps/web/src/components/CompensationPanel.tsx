import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Landmark, Lock, Plus, Trash2, Wallet } from 'lucide-react';
import { formatPaise, paiseToDecimal, parsePaise, type EmployeeCompensation, type SalaryComponent } from '@peopleos/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime } from '../lib/format';
import { Button, IconButton } from './ui/Button';
import { Card, CardHeader } from './ui/Card';
import { Dialog } from './ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from './ui/Feedback';
import { Field, Input, Select, Textarea } from './ui/Form';
import { Table, Td, Th } from './ui/Table';
import { useToast } from './ui/Toast';

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

function ReviseDialog({ employeeId, current, onClose }: { employeeId: string; current: EmployeeCompensation['current']; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const comps = useQuery({ queryKey: ['salary-components'], queryFn: () => api<SalaryComponent[]>('/api/salary-components') });
  const active = (comps.data ?? []).filter((c) => c.isActive);
  const [lines, setLines] = useState<{ componentId: string; monthly: string }[]>(
    current?.lines.map((l) => ({ componentId: l.componentId, monthly: paiseToDecimal(l.monthly) })) ?? [],
  );
  const [v, setV] = useState({ effectiveFrom: '', annualCtc: current ? paiseToDecimal(current.annualCtc) : '', reason: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const earnings = lines.reduce((s, l) => {
    const c = active.find((x) => x.id === l.componentId);
    const p = parsePaise(l.monthly);
    return c?.kind === 'EARNING' && p !== null ? s + p : s;
  }, 0);
  const m = useMutation({
    mutationFn: () => api(`/api/employees/${employeeId}/compensation`, { method: 'POST', body: { ...v, lines } }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['compensation', employeeId] }); toast('success', 'Compensation revision saved'); onClose(); },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError(errText(e)); },
  });
  const unused = active.filter((c) => !lines.some((l) => l.componentId === c.id));
  return (
    <Dialog open onClose={onClose} size="lg" title="Revise compensation" description="Creates a new effective-dated revision. Earlier revisions are kept unchanged."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="rev-form" loading={m.isPending} disabled={!lines.length}>Save revision</Button></>}>
      {comps.isPending ? <Skeleton className="h-40" /> : active.length === 0 ? (
        <EmptyState icon={Wallet} title="No salary components" description="Set up salary components in Payroll → Components first." />
      ) : (
        <form id="rev-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); setErrors({}); m.mutate(); }}>
          {error && <Alert>{error}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Effective from" required error={errors.effectiveFrom}>{(p) => <Input {...p} type="date" value={v.effectiveFrom} onChange={(e) => setV({ ...v, effectiveFrom: e.target.value })} />}</Field>
            <Field label="Annual CTC (₹)" required error={errors.annualCtc} hint={`Monthly earnings × 12 = ${formatPaise(earnings * 12)}`}>
              {(p) => <Input {...p} inputMode="decimal" value={v.annualCtc} onChange={(e) => setV({ ...v, annualCtc: e.target.value })} />}
            </Field>
          </div>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-[13px] font-medium">Monthly components (₹)</legend>
            {errors.lines && <p className="text-xs text-danger" role="alert">{errors.lines}</p>}
            {lines.map((l, i) => {
              const c = active.find((x) => x.id === l.componentId);
              return (
                <div key={l.componentId} className="flex items-center gap-2">
                  <span className="flex-1 text-sm">{c?.name ?? 'Inactive component'} {c && <span className="text-xs text-muted">{c.kind === 'DEDUCTION' ? '· deduction' : ''}</span>}</span>
                  <Input aria-label={`${c?.name ?? 'Component'} monthly amount`} inputMode="decimal" className="w-40 text-right tabular-nums" value={l.monthly}
                    aria-invalid={l.monthly !== '' && parsePaise(l.monthly) === null}
                    onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, monthly: e.target.value } : x)))} />
                  <IconButton label={`Remove ${c?.name ?? 'component'}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 className="size-4" /></IconButton>
                </div>
              );
            })}
            {unused.length > 0 && (
              <Select aria-label="Add component" className="w-64" value="" onChange={(e) => e.target.value && setLines([...lines, { componentId: e.target.value, monthly: '' }])}>
                <option value="">+ Add component…</option>
                {unused.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            )}
          </fieldset>
          <Field label="Reason" required error={errors.reason} hint="e.g. Annual revision 2026, promotion">{(p) => <Textarea {...p} maxLength={300} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} />}</Field>
        </form>
      )}
    </Dialog>
  );
}

function BankDialog({ employeeId, onClose }: { employeeId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({ accountHolder: '', accountNumber: '', ifsc: '', bankName: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api(`/api/employees/${employeeId}/payment-details`, { method: 'PUT', body: v }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['compensation', employeeId] }); toast('success', 'Bank details saved'); onClose(); },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError(errText(e)); },
  });
  return (
    <Dialog open onClose={onClose} title="Bank details for salary" description="The account number is encrypted and is only shown in full in the bank transfer file."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="bank-form" loading={m.isPending}>Save</Button></>}>
      <form id="bank-form" noValidate autoComplete="off" className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); m.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        <Field label="Account holder" required error={errors.accountHolder}>{(p) => <Input {...p} value={v.accountHolder} onChange={(e) => setV({ ...v, accountHolder: e.target.value })} />}</Field>
        <Field label="Account number" required error={errors.accountNumber}>{(p) => <Input {...p} inputMode="numeric" value={v.accountNumber} onChange={(e) => setV({ ...v, accountNumber: e.target.value })} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="IFSC" required error={errors.ifsc}>{(p) => <Input {...p} value={v.ifsc} maxLength={11} onChange={(e) => setV({ ...v, ifsc: e.target.value.toUpperCase() })} />}</Field>
          <Field label="Bank name" error={errors.bankName}>{(p) => <Input {...p} value={v.bankName} onChange={(e) => setV({ ...v, bankName: e.target.value })} />}</Field>
        </div>
      </form>
    </Dialog>
  );
}

/** Pay data for one employee. The API decides who may see it; this panel only renders what it is given. */
export function CompensationPanel({ employeeId, employeeName }: { employeeId: string; employeeName: string }) {
  const { me } = useAuth();
  const { data, isPending, error } = useQuery({ queryKey: ['compensation', employeeId], queryFn: () => api<EmployeeCompensation>(`/api/employees/${employeeId}/compensation`) });
  const [revising, setRevising] = useState(false);
  const [banking, setBanking] = useState(false);
  if (error) {
    if (error instanceof ApiError && error.status === 403) return <Card><EmptyState icon={Lock} title="Restricted information" description="Your role does not include access to pay information." /></Card>;
    return <Alert>{errText(error)}</Alert>;
  }
  if (isPending) return <Skeleton className="h-64" />;
  const cur = data.current;
  const earnings = cur?.lines.filter((l) => l.kind === 'EARNING') ?? [];
  const deductions = cur?.lines.filter((l) => l.kind === 'DEDUCTION') ?? [];
  const monthlyGross = earnings.reduce((s, l) => s + l.monthly, 0);
  const self = me?.employeeId === employeeId;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Card>
          <CardHeader title="Current salary structure" description={cur ? `Effective ${formatDate(cur.effectiveFrom)} · ${cur.reason}` : undefined}
            actions={data.canManage && <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setRevising(true)}>Revise</Button>} />
          {!cur ? (
            <EmptyState icon={Wallet} title="No compensation recorded" description={data.canManage ? `Add ${employeeName}'s salary structure to include them in payroll.` : 'Pay details have not been recorded yet.'} />
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-px bg-line">
                <div className="bg-surface p-4"><dt className="text-[13px] text-muted">Annual CTC</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{formatPaise(cur.annualCtc, { whole: true })}</dd></div>
                <div className="bg-surface p-4"><dt className="text-[13px] text-muted">Monthly gross (full month)</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{formatPaise(monthlyGross)}</dd></div>
              </dl>
              <Table caption="Salary components">
                <thead><tr><Th>Component</Th><Th className="text-right">Monthly</Th><Th className="text-right">Annual</Th></tr></thead>
                <tbody>
                  {[...earnings, ...deductions].map((l) => (
                    <tr key={l.componentId}>
                      <Td>{l.name} {l.kind === 'DEDUCTION' && <Badge>Deduction</Badge>}</Td>
                      <Td className="text-right tabular-nums">{formatPaise(l.monthly)}</Td>
                      <Td className="text-right tabular-nums">{formatPaise(l.monthly * 12)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              <p className="px-4 py-3 text-xs text-muted">Statutory deductions (PF, ESI, professional tax) and income tax are worked out in each payroll run.</p>
            </>
          )}
        </Card>
        <Card>
          <CardHeader title="Salary account" actions={data.canManage && <Button size="sm" onClick={() => setBanking(true)}>{data.paymentDetails ? 'Change' : 'Add'}</Button>} />
          {data.paymentDetails ? (
            <dl className="grid grid-cols-2 gap-4 p-4 text-sm">
              <div><dt className="text-xs text-muted">Account holder</dt><dd>{data.paymentDetails.accountHolder}</dd></div>
              <div><dt className="text-xs text-muted">Account</dt><dd className="tabular-nums">{data.paymentDetails.accountMasked}</dd></div>
              <div><dt className="text-xs text-muted">IFSC</dt><dd>{data.paymentDetails.ifsc}</dd></div>
              <div><dt className="text-xs text-muted">Bank</dt><dd>{data.paymentDetails.bankName ?? '—'}</dd></div>
              <p className="col-span-2 text-xs text-muted">Updated {formatDateTime(data.paymentDetails.updatedAt)}{self ? '. To change your account, contact payroll.' : ''}</p>
            </dl>
          ) : <EmptyState icon={Landmark} title="No bank account" description="Salary cannot be included in the bank transfer file until an account is added." />}
        </Card>
      </div>
      {data.revisions.length > 0 && (
        <Card>
          <CardHeader title="Revision history" description="Every change is kept. Revisions are never edited." />
          <Table caption="Compensation revision history">
            <thead><tr><Th>Effective from</Th><Th className="text-right">Annual CTC</Th><Th>Reason</Th><Th className="hidden md:table-cell">Recorded</Th></tr></thead>
            <tbody>
              {data.revisions.map((r) => (
                <tr key={r.id}>
                  <Td className="whitespace-nowrap">{formatDate(r.effectiveFrom)} {r.id === cur?.id && <Badge tone="success">Current</Badge>}</Td>
                  <Td className="text-right tabular-nums">{formatPaise(r.annualCtc, { whole: true })}</Td>
                  <Td>{r.reason}</Td>
                  <Td className="hidden text-muted md:table-cell">{formatDateTime(r.createdAt)}{r.createdBy ? ` · ${r.createdBy}` : ''}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
      {revising && <ReviseDialog employeeId={employeeId} current={cur} onClose={() => setRevising(false)} />}
      {banking && <BankDialog employeeId={employeeId} onClose={() => setBanking(false)} />}
    </div>
  );
}
