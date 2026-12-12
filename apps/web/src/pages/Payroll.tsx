import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, CalendarClock, FileWarning, Pencil, Plus, Scale, Trash2, Wallet } from 'lucide-react';
import {
  bpToPercent, formatPaise, type PayrollRunStatus, type PayrollRunSummary, type SalaryComponent, type StatutoryRule,
} from '@peopleos/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime, todayIn } from '../lib/format';
import { Button, IconButton } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState } from '../components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { TabPanel, Tabs, useUrlTab, type TabDef } from '../components/ui/Tabs';
import { useToast } from '../components/ui/Toast';
import { IncomeTaxAdmin } from './IncomeTax';
import { SettlementsList } from './Settlements';

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
export const periodLabel = (p: string) => new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${p}-01T00:00:00Z`));

const RUN_TONE: Record<PayrollRunStatus, 'neutral' | 'info' | 'warning' | 'success' | 'danger'> = {
  DRAFT: 'neutral', CALCULATED: 'warning', APPROVED: 'info', LOCKED: 'success', CANCELLED: 'neutral',
};
const RUN_LABEL: Record<PayrollRunStatus, string> = { DRAFT: 'Draft', CALCULATED: 'Awaiting approval', APPROVED: 'Approved', LOCKED: 'Locked & published', CANCELLED: 'Cancelled' };
export function RunStatus({ status }: { status: PayrollRunStatus }) {
  return <Badge tone={RUN_TONE[status]}><span className="size-1.5 rounded-full bg-current" aria-hidden />{RUN_LABEL[status]}</Badge>;
}

// ---------------------------------------------------------------- Runs
function NewRunDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [v, setV] = useState({ period: todayIn('Asia/Kolkata').slice(0, 7), lopSource: 'LEAVE_ONLY' });
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api<{ id: string }>('/api/payroll/runs', { method: 'POST', body: v }),
    onSuccess: (r) => { toast('success', 'Payroll run created'); navigate(`/payroll/runs/${r.id}`); },
    onError: (e) => setError(e instanceof ApiError && e.status === 409 ? 'A payroll run for this month already exists.' : errText(e)),
  });
  return (
    <Dialog open onClose={onClose} title="New payroll run" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="run-form" loading={m.isPending}>Create draft</Button></>}>
      <form id="run-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); m.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        <Field label="Pay period" required>{(p) => <Input {...p} type="month" value={v.period} onChange={(e) => setV({ ...v, period: e.target.value })} />}</Field>
        <Field label="Loss of pay based on" hint="Use attendance only if every employee records attendance in PeopleOS">{(p) => (
          <Select {...p} value={v.lopSource} onChange={(e) => setV({ ...v, lopSource: e.target.value })}>
            <option value="LEAVE_ONLY">Approved unpaid leave only</option>
            <option value="ATTENDANCE">Attendance (absent or unrecorded working days) and unpaid leave</option>
          </Select>)}
        </Field>
        <p className="text-xs text-muted">Nothing is paid or sent to anyone. A run is calculated, reviewed and approved by a different person, then locked.</p>
      </form>
    </Dialog>
  );
}

function Runs() {
  const { can } = useAuth();
  const [creating, setCreating] = useState(false);
  const { data, isPending, error } = useQuery({ queryKey: ['payroll-runs'], queryFn: () => api<PayrollRunSummary[]>('/api/payroll/runs') });
  return (
    <Card>
      <CardHeader title="Payroll runs" description="Draft → calculated → approved → locked. Locked runs can never be changed."
        actions={can('payroll.run') && <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>New run</Button>} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
        <Table caption="Payroll runs">
          <thead><tr><Th>Period</Th><Th>Status</Th><Th className="text-right">Employees</Th><Th className="text-right">Gross</Th><Th className="hidden text-right md:table-cell">Net pay</Th><Th className="hidden lg:table-cell">Last action</Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={6} rows={3} /> : data?.map((r) => (
              <tr key={r.id} className="hover:bg-surface-2">
                <Td><Link to={`/payroll/runs/${r.id}`} className="font-medium text-ink underline-offset-2 hover:underline">{periodLabel(r.period)}</Link>
                  {r.usesUnverifiedRules && r.status !== 'CANCELLED' && <p className="text-xs text-warning">Uses unverified statutory rules</p>}</Td>
                <Td><RunStatus status={r.status} /></Td>
                <Td className="text-right tabular-nums">{r.employeeCount}</Td>
                <Td className="text-right tabular-nums">{r.status === 'DRAFT' ? '—' : formatPaise(r.gross)}</Td>
                <Td className="hidden text-right tabular-nums md:table-cell">{r.status === 'DRAFT' ? '—' : formatPaise(r.net)}</Td>
                <Td className="hidden text-muted lg:table-cell">
                  {r.lockedAt ? `Locked ${formatDateTime(r.lockedAt)} by ${r.lockedBy}` : r.approvedAt ? `Approved ${formatDateTime(r.approvedAt)} by ${r.approvedBy}`
                    : r.calculatedAt ? `Calculated ${formatDateTime(r.calculatedAt)} by ${r.calculatedBy}` : `Created ${formatDateTime(r.createdAt)}`}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {data?.length === 0 && <EmptyState icon={CalendarClock} title="No payroll runs yet" description={can('payroll.run') ? 'Create a draft run for a month to calculate pay.' : 'Runs appear here once payroll is processed.'} />}
      {creating && <NewRunDialog onClose={() => setCreating(false)} />}
    </Card>
  );
}

// ---------------------------------------------------------------- Components
function ComponentDialog({ c, onClose }: { c: SalaryComponent | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({ code: c?.code ?? '', name: c?.name ?? '', kind: c?.kind ?? 'EARNING', isPfWage: c?.isPfWage ?? false, isTaxable: c?.isTaxable ?? true, prorate: c?.prorate ?? true, sortOrder: String(c?.sortOrder ?? 100), isActive: c?.isActive ?? true });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => {
      const body = { ...v, sortOrder: Number(v.sortOrder) };
      if (c) { const { code: _c, kind: _k, ...rest } = body; return api(`/api/salary-components/${c.id}`, { method: 'PATCH', body: rest }); }
      return api('/api/salary-components', { method: 'POST', body });
    },
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['salary-components'] }); toast('success', c ? 'Component updated' : 'Component added'); onClose(); },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError(errText(e)); },
  });
  return (
    <Dialog open onClose={onClose} title={c ? `Edit ${c.name}` : 'Add salary component'} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="comp-form" loading={m.isPending}>Save</Button></>}>
      <form id="comp-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); m.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-[9rem_1fr]">
          <Field label="Code" required error={errors.code}>{(p) => <Input {...p} disabled={!!c} value={v.code} maxLength={16} onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase() })} />}</Field>
          <Field label="Name" required error={errors.name}>{(p) => <Input {...p} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Type" error={errors.kind}>{(p) => (
            <Select {...p} disabled={!!c} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as 'EARNING' | 'DEDUCTION', isPfWage: false })}>
              <option value="EARNING">Earning</option><option value="DEDUCTION">Deduction</option>
            </Select>)}
          </Field>
          <Field label="Display order" error={errors.sortOrder}>{(p) => <Input {...p} type="number" min="0" value={v.sortOrder} onChange={(e) => setV({ ...v, sortOrder: e.target.value })} />}</Field>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {v.kind === 'EARNING' && <Checkbox label="Counts towards PF wages" checked={v.isPfWage} onChange={(e) => setV({ ...v, isPfWage: e.target.checked })} />}
          <Checkbox label="Reduce for loss-of-pay days" checked={v.prorate} onChange={(e) => setV({ ...v, prorate: e.target.checked })} />
          {v.kind === 'EARNING' && <Checkbox label="Taxable" checked={v.isTaxable} onChange={(e) => setV({ ...v, isTaxable: e.target.checked })} />}
          {c && <Checkbox label="Active" checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />}
        </div>
      </form>
    </Dialog>
  );
}

function Components() {
  const { can } = useAuth();
  const { data, isPending, error } = useQuery({ queryKey: ['salary-components'], queryFn: () => api<SalaryComponent[]>('/api/salary-components') });
  const [editing, setEditing] = useState<SalaryComponent | null | 'new'>(null);
  const manage = can('compensation.manage');
  return (
    <Card>
      <CardHeader title="Salary components" description="Building blocks of each employee's salary structure"
        actions={manage && <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add component</Button>} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
        <Table caption="Salary components">
          <thead><tr><Th>Component</Th><Th>Type</Th><Th className="hidden md:table-cell">Rules</Th><Th>Status</Th>{manage && <Th className="w-12"><span className="sr-only">Edit</span></Th>}</tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={5} rows={3} /> : data?.map((c) => (
              <tr key={c.id}>
                <Td><p className="font-medium">{c.name}</p><p className="text-xs text-muted">{c.code}</p></Td>
                <Td>{c.kind === 'EARNING' ? 'Earning' : 'Deduction'}</Td>
                <Td className="hidden text-muted md:table-cell">{[c.isPfWage && 'PF wage', c.prorate ? 'Prorated for LOP' : 'Fixed', c.kind === 'EARNING' && (c.isTaxable ? 'Taxable' : 'Non-taxable')].filter(Boolean).join(' · ')}</Td>
                <Td>{c.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                {manage && <Td><IconButton label={`Edit ${c.name}`} onClick={() => setEditing(c)}><Pencil className="size-4" /></IconButton></Td>}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {data?.length === 0 && <EmptyState icon={Wallet} title="No components" description="Typical components are Basic, HRA and Special allowance." />}
      {editing && <ComponentDialog c={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

// ---------------------------------------------------------------- Statutory rules
function describeParams(r: StatutoryRule) {
  const p = r.params as Record<string, unknown>;
  if (r.kind === 'PT') {
    const slabs = (p.slabs as { upTo: number | null; amount: number }[]).slice().sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
    return slabs.map((s) => `${s.upTo === null ? 'above' : `up to ${formatPaise(s.upTo, { whole: true })}`}: ${formatPaise(s.amount, { whole: true })}`).join(' · ');
  }
  const base = `Employee ${bpToPercent(p.employeeRate as number)}% · Employer ${bpToPercent(p.employerRate as number)}%`;
  if (r.kind === 'PF') return `${base}${p.wageCeiling ? ` · wage ceiling ${formatPaise(p.wageCeiling as number, { whole: true })}` : ' · no wage ceiling'}`;
  return `${base} · applies when monthly gross ≤ ${formatPaise(p.grossCeiling as number, { whole: true })}`;
}

function RuleDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [kind, setKind] = useState<'PF' | 'ESI' | 'PT'>('PF');
  const [v, setV] = useState({ jurisdiction: 'IN', effectiveFrom: '', effectiveTo: '', sourceReference: '', notes: '', employeeRate: '', employerRate: '', ceiling: '', roundTo: 'RUPEE' });
  const [slabs, setSlabs] = useState<{ upTo: string; amount: string }[]>([{ upTo: '', amount: '' }, { upTo: '', amount: '' }]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => {
      const params = kind === 'PT'
        ? { roundTo: v.roundTo, slabs: slabs.map((s, i) => ({ upTo: i === slabs.length - 1 ? null : s.upTo, amount: s.amount })) }
        : { roundTo: v.roundTo, employeeRate: v.employeeRate, employerRate: v.employerRate, ...(kind === 'PF' ? { wageCeiling: v.ceiling || null } : { grossCeiling: v.ceiling }) };
      return api('/api/statutory-rules', { method: 'POST', body: { kind, jurisdiction: v.jurisdiction, effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo || null, sourceReference: v.sourceReference, notes: v.notes, params } });
    },
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['statutory-rules'] }); toast('success', 'Rule added as unverified'); onClose(); },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.code === 'OVERLAP' ? 'A rule of this kind already covers these dates for this jurisdiction. Close the existing rule first.' : e.message); } else setError(errText(e)); },
  });
  return (
    <Dialog open onClose={onClose} size="lg" title="Add statutory rule" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="rule-form" loading={m.isPending}>Add rule</Button></>}>
      <form id="rule-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); setErrors({}); m.mutate(); }}>
        <Alert tone="info">Enter the figures exactly as published in the official notification for the jurisdiction and period. New rules start as <strong>unverified</strong>; a payroll approver must check them against the source before a real payroll can be approved.</Alert>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Rule">{(p) => (
            <Select {...p} value={kind} onChange={(e) => { const k = e.target.value as typeof kind; setKind(k); setV({ ...v, jurisdiction: k === 'PT' ? '' : 'IN' }); }}>
              <option value="PF">Provident Fund</option><option value="ESI">ESI</option><option value="PT">Professional Tax</option>
            </Select>)}
          </Field>
          <Field label="Jurisdiction" required error={errors.jurisdiction} hint={kind === 'PT' ? 'State name exactly as on locations' : 'IN for national rules'}>
            {(p) => <Input {...p} value={v.jurisdiction} onChange={(e) => setV({ ...v, jurisdiction: e.target.value })} />}
          </Field>
          <Field label="Rounding">{(p) => (
            <Select {...p} value={v.roundTo} onChange={(e) => setV({ ...v, roundTo: e.target.value })}>
              <option value="RUPEE">Nearest rupee</option><option value="PAISE">Nearest paisa</option>
            </Select>)}
          </Field>
          <Field label="Effective from" required error={errors.effectiveFrom}>{(p) => <Input {...p} type="date" value={v.effectiveFrom} onChange={(e) => setV({ ...v, effectiveFrom: e.target.value })} />}</Field>
          <Field label="Effective to" error={errors.effectiveTo} hint="Leave empty if open-ended">{(p) => <Input {...p} type="date" value={v.effectiveTo} onChange={(e) => setV({ ...v, effectiveTo: e.target.value })} />}</Field>
        </div>
        {kind !== 'PT' ? (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Employee rate (%)" required error={errors['params.employeeRate'] ?? errors.params}>{(p) => <Input {...p} inputMode="decimal" value={v.employeeRate} onChange={(e) => setV({ ...v, employeeRate: e.target.value })} />}</Field>
            <Field label="Employer rate (%)" required>{(p) => <Input {...p} inputMode="decimal" value={v.employerRate} onChange={(e) => setV({ ...v, employerRate: e.target.value })} />}</Field>
            <Field label={kind === 'PF' ? 'Wage ceiling (₹/month)' : 'Eligibility: gross up to (₹/month)'} required={kind === 'ESI'} hint={kind === 'PF' ? 'Empty = no ceiling' : undefined}>
              {(p) => <Input {...p} inputMode="decimal" value={v.ceiling} onChange={(e) => setV({ ...v, ceiling: e.target.value })} />}
            </Field>
          </div>
        ) : (
          <fieldset className="space-y-2">
            <legend className="mb-1 text-[13px] font-medium">Monthly slabs by gross salary (₹)</legend>
            {errors.params && <p className="text-xs text-danger" role="alert">{errors.params}</p>}
            {slabs.map((s, i) => (
              <div key={i} className="flex items-center gap-2 text-sm">
                <span className="w-16 text-muted">{i === slabs.length - 1 ? 'Above' : 'Up to'}</span>
                {i === slabs.length - 1 ? <span className="w-36 text-muted">previous slab</span>
                  : <Input aria-label={`Slab ${i + 1} upper limit`} className="w-36" inputMode="decimal" value={s.upTo} onChange={(e) => setSlabs(slabs.map((x, j) => (j === i ? { ...x, upTo: e.target.value } : x)))} />}
                <span className="text-muted">tax</span>
                <Input aria-label={`Slab ${i + 1} amount`} className="w-28" inputMode="decimal" value={s.amount} onChange={(e) => setSlabs(slabs.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
                {slabs.length > 1 && <IconButton label={`Remove slab ${i + 1}`} onClick={() => setSlabs(slabs.filter((_, j) => j !== i))}><Trash2 className="size-4" /></IconButton>}
              </div>
            ))}
            <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setSlabs([...slabs.slice(0, -1), { upTo: '', amount: '' }, slabs[slabs.length - 1]!])}>Add slab</Button>
          </fieldset>
        )}
        <Field label="Source reference" error={errors.sourceReference} hint="Notification number, circular or URL of the official source">{(p) => <Input {...p} value={v.sourceReference} onChange={(e) => setV({ ...v, sourceReference: e.target.value })} />}</Field>
        <Field label="Notes" error={errors.notes}>{(p) => <Textarea {...p} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

function VerifyDialog({ rule, onClose }: { rule: StatutoryRule; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [src, setSrc] = useState(rule.sourceReference ?? '');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api(`/api/statutory-rules/${rule.id}/verify`, { method: 'POST', body: { sourceReference: src } }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['statutory-rules'] }); toast('success', 'Rule marked as verified'); onClose(); },
    onError: (e) => setError(errText(e)),
  });
  return (
    <Dialog open onClose={onClose} title={`Verify ${rule.kind} rule (${rule.jurisdiction})`} description={describeParams(rule)}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!confirmed || !src.trim()} loading={m.isPending} onClick={() => m.mutate()}>Mark verified</Button></>}>
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Official source checked" required hint="Notification number, circular or URL">{(p) => <Input {...p} value={src} onChange={(e) => setSrc(e.target.value)} />}</Field>
        <Checkbox label={`I have checked these rates, thresholds and the effective date (${formatDate(rule.effectiveFrom)}) against that source.`} checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
      </div>
    </Dialog>
  );
}

function Rules() {
  const { can } = useAuth();
  const { data, isPending, error } = useQuery({ queryKey: ['statutory-rules'], queryFn: () => api<StatutoryRule[]>('/api/statutory-rules') });
  const [adding, setAdding] = useState(false);
  const [verifying, setVerifying] = useState<StatutoryRule | null>(null);
  const unverified = data?.filter((r) => r.verificationStatus === 'UNVERIFIED').length ?? 0;
  return (
    <div className="space-y-4">
      <Alert tone="info" title="Statutory rates are your data, not built in">
        PeopleOS does not ship PF, ESI or professional-tax rates. Enter them from official notifications for each jurisdiction and period, and have a second person verify them. Income tax has its own rule sets under the Income tax tab.
      </Alert>
      {unverified > 0 && <Alert title={`${unverified} rule(s) not verified`}>Payroll for a real company cannot be approved while it uses unverified rules.</Alert>}
      <Card>
        <CardHeader title="Statutory rules" actions={can('compensation.manage') && <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add rule</Button>} />
        {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
          <Table caption="Statutory rules">
            <thead><tr><Th>Rule</Th><Th>Period</Th><Th className="hidden md:table-cell">Parameters</Th><Th>Verification</Th><Th className="w-28"><span className="sr-only">Actions</span></Th></tr></thead>
            <tbody>
              {isPending ? <SkeletonRows cols={5} rows={3} /> : data?.map((r) => (
                <tr key={r.id}>
                  <Td><p className="font-medium">{r.kind === 'PF' ? 'Provident Fund' : r.kind === 'ESI' ? 'ESI' : 'Professional Tax'}</p><p className="text-xs text-muted">{r.jurisdiction}</p></Td>
                  <Td className="whitespace-nowrap">{formatDate(r.effectiveFrom)} – {r.effectiveTo ? formatDate(r.effectiveTo) : 'open'}</Td>
                  <Td className="hidden max-w-md text-muted md:table-cell">{describeParams(r)}{r.notes && <p className="text-xs">{r.notes}</p>}</Td>
                  <Td>
                    {r.verificationStatus === 'VERIFIED'
                      ? <><Badge tone="success"><BadgeCheck className="size-3" aria-hidden />Verified</Badge><p className="mt-1 max-w-48 truncate text-xs text-muted" title={r.sourceReference ?? ''}>{r.verifiedBy} · {r.sourceReference}</p></>
                      : <Badge tone="warning"><FileWarning className="size-3" aria-hidden />Unverified</Badge>}
                  </Td>
                  <Td>{r.verificationStatus === 'UNVERIFIED' && can('payroll.approve') && <Button size="sm" onClick={() => setVerifying(r)}>Verify</Button>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {data?.length === 0 && <EmptyState icon={Scale} title="No statutory rules" description="Without rules, PF, ESI and professional tax are not deducted, and each run says so." />}
      </Card>
      {adding && <RuleDialog onClose={() => setAdding(false)} />}
      {verifying && <VerifyDialog rule={verifying} onClose={() => setVerifying(null)} />}
    </div>
  );
}

type PayTab = 'runs' | 'settlements' | 'components' | 'rules' | 'tax';
export function PayrollPage() {
  const { can } = useAuth();
  const tabs: TabDef<PayTab>[] = [
    ...(can('payroll.read') ? [{ id: 'runs' as const, label: 'Runs' }, { id: 'settlements' as const, label: 'Settlements' }] : []),
    { id: 'components', label: 'Salary components' },
    { id: 'rules', label: 'Statutory rules' },
    { id: 'tax', label: 'Income tax' },
  ];
  const [tab, setTab] = useUrlTab(tabs, tabs[0]!.id);
  return (
    <>
      <PageHeader title="Payroll" description="Monthly payroll with a traceable calculation ledger" crumbs={[{ label: 'Home', to: '/' }, { label: 'Payroll' }]} />
      <Tabs tabs={tabs} active={tab} onChange={setTab} label="Payroll sections" />
      <TabPanel id={tab}>
        {tab === 'runs' && <Runs />}
        {tab === 'settlements' && <SettlementsList />}
        {tab === 'components' && <Components />}
        {tab === 'rules' && <Rules />}
        {tab === 'tax' && <IncomeTaxAdmin />}
      </TabPanel>
    </>
  );
}
