import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Calculator, FileWarning, Landmark, Plus, Trash2 } from 'lucide-react';
import {
  bpToPercent, formatPaise, paiseToDecimal, TAX_REGIME_LABELS,
  type TaxDeclaration, type TaxRegime, type TaxRuleSet, type TaxWorksheet, type TdsSuggestion,
} from '@peopleos/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errText, useSubmit } from '../lib/forms';
import { formatDate, formatDateTime, todayIn } from '../lib/format';
import { Button, IconButton } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea } from '../components/ui/Form';
import { SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';

export function fyOf(period: string) {
  const y = Number(period.slice(0, 4));
  const start = Number(period.slice(5, 7)) >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
const currentPeriod = () => todayIn('Asia/Kolkata').slice(0, 7);
const rupees = (p: number | null | undefined) => (p === null || p === undefined ? '' : paiseToDecimal(p).replace(/\.00$/, ''));
const DECL_TONE = { SUBMITTED: 'warning', VERIFIED: 'success', REJECTED: 'danger', NONE: 'neutral' } as const;
const DECL_LABEL = { SUBMITTED: 'Awaiting verification', VERIFIED: 'Verified', REJECTED: 'Returned', NONE: 'Not submitted' } as const;

// ---------------------------------------------------------------- Worksheet (shared)
export function WorksheetView({ ws }: { ws: TaxWorksheet }) {
  const row = (label: string, amount: number, opts: { strong?: boolean; minus?: boolean; note?: string } = {}) => (
    <tr key={label} className={opts.strong ? 'font-medium' : ''}>
      <Td>{label}{opts.note && <p className="text-xs text-muted">{opts.note}</p>}</Td>
      <Td className="text-right tabular-nums">{opts.minus && amount > 0 ? '− ' : ''}{formatPaise(amount)}</Td>
    </tr>
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone="info">{TAX_REGIME_LABELS[ws.regime]}</Badge>
        <span className="text-muted">{ws.regimeSource === 'DECLARATION' ? 'chosen in the declaration' : 'company default'}</span>
        <Badge tone={DECL_TONE[ws.declarationStatus]}>Declaration: {DECL_LABEL[ws.declarationStatus]}</Badge>
        {ws.ruleSet && (ws.ruleSet.verified
          ? <Badge tone="success"><BadgeCheck className="size-3" aria-hidden />Rules verified</Badge>
          : <Badge tone="warning"><FileWarning className="size-3" aria-hidden />Rules not verified</Badge>)}
      </div>
      {ws.blockedReason && <Alert title="No suggestion">{ws.blockedReason}</Alert>}
      {ws.warnings.length > 0 && (
        <ul className="list-disc space-y-1 rounded-md border border-line bg-surface-2 py-2 pl-8 pr-3 text-xs text-muted">{ws.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
      )}
      {!ws.blockedReason && (
        <Table caption={`Income tax worksheet for ${ws.financialYear}`}>
          <tbody>
            {ws.income.map((l) => row(l.label, l.amount, { note: l.note }))}
            {row('Gross income', ws.grossIncome, { strong: true })}
            {ws.deductions.map((l) => row(l.label, l.amount, { minus: true, note: l.note }))}
            {row('Taxable income', ws.taxableIncome, { strong: true })}
            {ws.slabs.filter((s) => s.tax > 0).map((s) => row(`${bpToPercent(s.rate)}% on ${formatPaise(s.from, { whole: true })} – ${s.upTo === null ? 'above' : formatPaise(s.upTo, { whole: true })}`, s.tax))}
            {row('Tax on income', ws.taxBeforeRebate)}
            {ws.rebate > 0 && row('Rebate / marginal relief', ws.rebate, { minus: true })}
            {ws.cess > 0 && row('Cess', ws.cess)}
            {row(`Projected tax for ${ws.financialYear}`, ws.annualTax, { strong: true })}
            {row('Already deducted', ws.tdsToDate, { minus: true })}
            {row(`Suggested TDS per month (${ws.remainingMonths} month${ws.remainingMonths === 1 ? '' : 's'} left)`, ws.suggestedMonthlyTds, { strong: true })}
          </tbody>
        </Table>
      )}
      <p className="text-xs text-muted">An estimate from the information on record. It is not tax advice; payroll staff review it before any deduction is made.</p>
    </div>
  );
}

function WorksheetDialog({ employeeId, period, title, onClose }: { employeeId: string; period: string; title: string; onClose: () => void }) {
  const { data, isPending, error } = useQuery({ queryKey: ['tax-worksheet', employeeId, period], queryFn: () => api<TaxWorksheet>(`/api/tax/worksheet?employeeId=${employeeId}&period=${period}`) });
  return (
    <Dialog open onClose={onClose} size="lg" title={title} footer={<Button onClick={onClose}>Close</Button>}>
      {error ? <Alert>{errText(error)}</Alert> : isPending ? <Skeleton className="h-64" /> : <WorksheetView ws={data} />}
    </Dialog>
  );
}

// ---------------------------------------------------------------- Rule sets (payroll)
interface SetForm {
  financialYear: string; regime: TaxRegime; isDefault: boolean; slabs: { upTo: string; rate: string }[]; standardDeduction: string;
  rebateOn: boolean; rebateLimit: string; rebateMax: string; marginalRelief: boolean; cess: string; caps: { section: string; cap: string }[];
  manualAbove: string; roundTo: string; sourceReference: string; notes: string;
}
function toForm(s?: TaxRuleSet): SetForm {
  if (!s) {
    return { financialYear: fyOf(currentPeriod()), regime: 'NEW', isDefault: false, slabs: [{ upTo: '', rate: '' }, { upTo: '', rate: '' }], standardDeduction: '',
      rebateOn: false, rebateLimit: '', rebateMax: '', marginalRelief: false, cess: '', caps: [], manualAbove: '', roundTo: 'RUPEE', sourceReference: '', notes: '' };
  }
  const p = s.params;
  return {
    financialYear: s.financialYear, regime: s.regime, isDefault: s.isDefault, slabs: p.slabs.map((x) => ({ upTo: rupees(x.upTo), rate: bpToPercent(x.rate) })),
    standardDeduction: rupees(p.standardDeduction), rebateOn: !!p.rebate, rebateLimit: rupees(p.rebate?.incomeLimit), rebateMax: rupees(p.rebate?.maxRebate),
    marginalRelief: p.rebate?.marginalRelief ?? false, cess: bpToPercent(p.cess), caps: p.deductionCaps.map((c) => ({ section: c.section, cap: rupees(c.cap) })),
    manualAbove: rupees(p.manualAbove), roundTo: p.roundTo, sourceReference: s.sourceReference ?? '', notes: s.notes ?? '',
  };
}

function RuleSetDialog({ existing, onClose }: { existing?: TaxRuleSet; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState<SetForm>(() => toForm(existing));
  const set = (patch: Partial<SetForm>) => setV((x) => ({ ...x, ...patch }));
  const m = useSubmit(() => api(existing ? `/api/tax/rule-sets/${existing.id}` : '/api/tax/rule-sets', {
    method: existing ? 'PUT' : 'POST',
    body: {
      financialYear: v.financialYear, regime: v.regime, isDefault: v.isDefault, sourceReference: v.sourceReference, notes: v.notes,
      params: {
        slabs: v.slabs.map((s, i) => ({ upTo: i === v.slabs.length - 1 ? null : s.upTo, rate: s.rate || '0' })),
        standardDeduction: v.standardDeduction || '0', cess: v.cess || '0', roundTo: v.roundTo,
        rebate: v.rebateOn ? { incomeLimit: v.rebateLimit, maxRebate: v.rebateMax, marginalRelief: v.marginalRelief } : null,
        deductionCaps: v.caps.filter((c) => c.section.trim()).map((c) => ({ section: c.section, cap: c.cap.trim() ? c.cap : null })),
        manualAbove: v.manualAbove.trim() ? v.manualAbove : null,
      },
    },
  }), async () => { await qc.invalidateQueries({ queryKey: ['tax-rule-sets'] }); toast('success', existing ? 'Rule set updated' : 'Rule set added'); onClose(); });
  const e = m.errors;
  const paramErr = Object.entries(e).filter(([k]) => k.startsWith('params')).map(([, msg]) => msg)[0];
  return (
    <Dialog open onClose={onClose} size="lg" title={existing ? 'Edit income-tax rule set' : 'Add income-tax rule set'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="taxset-form" loading={m.isPending}>{existing ? 'Save' : 'Add rule set'}</Button></>}>
      <form id="taxset-form" noValidate className="space-y-4" onSubmit={(ev) => { ev.preventDefault(); m.mutate(); }}>
        <Alert tone="info">Enter the slabs, limits and rates exactly as published for this financial year and regime. A rule set starts as <strong>unverified</strong>; a payroll approver who did not enter it checks it against the official source.</Alert>
        {m.error && <Alert>{m.error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Financial year" required error={e.financialYear} hint="e.g. 2026-27">{(p) => <Input {...p} value={v.financialYear} onChange={(x) => set({ financialYear: x.target.value })} />}</Field>
          <Field label="Regime" error={e.regime}>{(p) => (
            <Select {...p} value={v.regime} onChange={(x) => set({ regime: x.target.value as TaxRegime })}>
              <option value="NEW">{TAX_REGIME_LABELS.NEW}</option><option value="OLD">{TAX_REGIME_LABELS.OLD}</option>
            </Select>)}
          </Field>
          <Field label="Rounding of tax">{(p) => (
            <Select {...p} value={v.roundTo} onChange={(x) => set({ roundTo: x.target.value })}><option value="RUPEE">Nearest rupee</option><option value="PAISE">Nearest paisa</option></Select>)}
          </Field>
        </div>
        <Checkbox label="Default regime for employees who have not chosen one" checked={v.isDefault} onChange={(x) => set({ isDefault: x.target.checked })} />
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[13px] font-medium">Annual slabs on taxable income (₹)</legend>
          {paramErr && <p className="text-xs text-danger" role="alert">{paramErr}</p>}
          {v.slabs.map((s, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="w-14 text-muted">{i === v.slabs.length - 1 ? 'Above' : 'Up to'}</span>
              {i === v.slabs.length - 1 ? <span className="w-36 text-muted">previous slab</span>
                : <Input aria-label={`Slab ${i + 1} upper limit`} className="w-36" inputMode="decimal" value={s.upTo} onChange={(x) => set({ slabs: v.slabs.map((y, j) => (j === i ? { ...y, upTo: x.target.value } : y)) })} />}
              <span className="text-muted">rate %</span>
              <Input aria-label={`Slab ${i + 1} rate`} className="w-20" inputMode="decimal" value={s.rate} onChange={(x) => set({ slabs: v.slabs.map((y, j) => (j === i ? { ...y, rate: x.target.value } : y)) })} />
              {v.slabs.length > 1 && <IconButton label={`Remove slab ${i + 1}`} onClick={() => set({ slabs: v.slabs.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></IconButton>}
            </div>
          ))}
          <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => set({ slabs: [...v.slabs.slice(0, -1), { upTo: '', rate: '' }, v.slabs[v.slabs.length - 1]!] })}>Add slab</Button>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Standard deduction (₹)">{(p) => <Input {...p} inputMode="decimal" value={v.standardDeduction} onChange={(x) => set({ standardDeduction: x.target.value })} />}</Field>
          <Field label="Cess (%)">{(p) => <Input {...p} inputMode="decimal" value={v.cess} onChange={(x) => set({ cess: x.target.value })} />}</Field>
          <Field label="Manual above (₹)" hint="Stop and work out by hand above this taxable income (surcharge is not calculated)">{(p) => <Input {...p} inputMode="decimal" value={v.manualAbove} onChange={(x) => set({ manualAbove: x.target.value })} />}</Field>
        </div>
        <fieldset className="space-y-2 rounded-md border border-line p-3">
          <legend className="px-1 text-[13px] font-medium">Rebate</legend>
          <Checkbox label="This regime has a rebate" checked={v.rebateOn} onChange={(x) => set({ rebateOn: x.target.checked })} />
          {v.rebateOn && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="For taxable income up to (₹)" required>{(p) => <Input {...p} inputMode="decimal" value={v.rebateLimit} onChange={(x) => set({ rebateLimit: x.target.value })} />}</Field>
              <Field label="Maximum rebate (₹)" required>{(p) => <Input {...p} inputMode="decimal" value={v.rebateMax} onChange={(x) => set({ rebateMax: x.target.value })} />}</Field>
              <Checkbox label="Marginal relief: tax just above the limit cannot exceed the income above it" checked={v.marginalRelief} onChange={(x) => set({ marginalRelief: x.target.checked })} />
            </div>
          )}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[13px] font-medium">Deduction sections allowed under this regime</legend>
          <p className="text-xs text-muted">Sections an employee declares that are not listed here are ignored. Leave the cap empty for no limit.</p>
          {v.caps.map((c, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
              <Input aria-label={`Section ${i + 1}`} placeholder="Section" className="w-28" value={c.section} onChange={(x) => set({ caps: v.caps.map((y, j) => (j === i ? { ...y, section: x.target.value } : y)) })} />
              <span className="text-muted">cap ₹</span>
              <Input aria-label={`Section ${i + 1} cap`} className="w-36" inputMode="decimal" value={c.cap} onChange={(x) => set({ caps: v.caps.map((y, j) => (j === i ? { ...y, cap: x.target.value } : y)) })} />
              <IconButton label={`Remove section ${i + 1}`} onClick={() => set({ caps: v.caps.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></IconButton>
            </div>
          ))}
          <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => set({ caps: [...v.caps, { section: '', cap: '' }] })}>Add section</Button>
        </fieldset>
        <Field label="Source reference" error={e.sourceReference} hint="Finance Act, notification or circular these figures come from">{(p) => <Input {...p} value={v.sourceReference} onChange={(x) => set({ sourceReference: x.target.value })} />}</Field>
        <Field label="Notes" error={e.notes}>{(p) => <Textarea {...p} value={v.notes} onChange={(x) => set({ notes: x.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

function VerifySetDialog({ s, onClose }: { s: TaxRuleSet; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [src, setSrc] = useState(s.sourceReference ?? '');
  const [ok, setOk] = useState(false);
  const m = useSubmit(() => api(`/api/tax/rule-sets/${s.id}/verify`, { method: 'POST', body: { sourceReference: src } }),
    async () => { await qc.invalidateQueries({ queryKey: ['tax-rule-sets'] }); toast('success', 'Rule set verified'); onClose(); });
  return (
    <Dialog open onClose={onClose} title={`Verify ${s.financialYear} · ${TAX_REGIME_LABELS[s.regime]}`} description={describeSet(s)}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!ok || !src.trim()} loading={m.isPending} onClick={() => m.mutate()}>Mark verified</Button></>}>
      <div className="space-y-4">
        {m.error && <Alert>{m.error}</Alert>}
        <Field label="Official source checked" required>{(p) => <Input {...p} value={src} onChange={(x) => setSrc(x.target.value)} />}</Field>
        <Checkbox label="I have checked every slab, limit, rate and cap against that source for this financial year." checked={ok} onChange={(x) => setOk(x.target.checked)} />
      </div>
    </Dialog>
  );
}

function describeSet(s: TaxRuleSet) {
  const p = s.params;
  const w = (x: number) => formatPaise(x, { whole: true });
  const slabs = p.slabs.map((x) => `${bpToPercent(x.rate)}%${x.upTo === null ? ' above' : ` to ${w(x.upTo)}`}`).join(', ');
  const caps = p.deductionCaps.length ? ` Sections: ${p.deductionCaps.map((c) => `${c.section}${c.cap === null ? '' : ` (cap ${w(c.cap)})`}`).join(', ')}.` : '';
  return `Slabs: ${slabs}. Standard deduction ${w(p.standardDeduction)}. ${p.rebate ? `Rebate up to ${w(p.rebate.maxRebate)} for income to ${w(p.rebate.incomeLimit)}${p.rebate.marginalRelief ? ' with marginal relief' : ''}. ` : ''}Cess ${bpToPercent(p.cess)}%.${caps}`;
}

function ReviewDialog({ d, onClose }: { d: TaxDeclaration; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [viewWs, setViewWs] = useState(false);
  const m = useSubmit((decision: 'VERIFY' | 'REJECT') => api(`/api/tax/declarations/${d.id}/review`, { method: 'POST', body: { decision, note } }),
    async (_r, decision) => { await qc.invalidateQueries({ queryKey: ['tax-declarations'] }); toast('success', decision === 'VERIFY' ? 'Declaration verified' : 'Declaration returned'); onClose(); });
  return (
    <Dialog open onClose={onClose} size="lg" title={`Tax declaration · ${d.employee.fullName}`} description={`${d.financialYear} · ${TAX_REGIME_LABELS[d.regime]} · submitted ${formatDateTime(d.submittedAt)}`}
      footer={<><Button onClick={onClose}>Close</Button><Button variant="danger" loading={m.isPending && m.variables === 'REJECT'} onClick={() => m.mutate('REJECT')}>Return</Button><Button variant="primary" loading={m.isPending && m.variables === 'VERIFY'} onClick={() => m.mutate('VERIFY')}>Verify</Button></>}>
      <div className="space-y-4">
        {m.error && <Alert>{m.error}</Alert>}
        <Table caption="Declared figures">
          <tbody>
            {d.deductions.map((x, i) => <tr key={i}><Td>Section {x.section}{x.description && <p className="text-xs text-muted">{x.description}</p>}</Td><Td className="text-right tabular-nums">{formatPaise(x.amount)}</Td></tr>)}
            {d.deductions.length === 0 && <tr><Td className="text-muted">No deductions declared</Td><Td /></tr>}
            <tr><Td>Other income</Td><Td className="text-right tabular-nums">{formatPaise(d.otherIncome)}</Td></tr>
            <tr><Td>Previous employer salary / TDS this year</Td><Td className="text-right tabular-nums">{formatPaise(d.previousEmployerIncome)} / {formatPaise(d.previousEmployerTds)}</Td></tr>
          </tbody>
        </Table>
        <p className="text-xs text-muted">Check the supporting proofs the employee gave you before verifying. Verified figures are used in TDS suggestions.</p>
        <Field label="Note" hint="Required when returning the declaration; the employee sees it">{(p) => <Textarea {...p} value={note} onChange={(x) => setNote(x.target.value)} />}</Field>
        <Button size="sm" variant="ghost" icon={<Calculator className="size-4" />} onClick={() => setViewWs(true)}>Preview worksheet</Button>
      </div>
      {viewWs && <WorksheetDialog employeeId={d.employee.id} period={currentPeriod()} title={`Worksheet · ${d.employee.fullName}`} onClose={() => setViewWs(false)} />}
    </Dialog>
  );
}

export function IncomeTaxAdmin() {
  const { can } = useAuth();
  const [fy, setFy] = useState(fyOf(currentPeriod()));
  const sets = useQuery({ queryKey: ['tax-rule-sets'], queryFn: () => api<TaxRuleSet[]>('/api/tax/rule-sets') });
  const decls = useQuery({ queryKey: ['tax-declarations', fy], enabled: can('payroll.run') && /^\d{4}-\d{2}$/.test(fy),
    queryFn: () => api<TaxDeclaration[]>(`/api/tax/declarations?fy=${fy}`) });
  const [editing, setEditing] = useState<TaxRuleSet | 'new' | null>(null);
  const [verifying, setVerifying] = useState<TaxRuleSet | null>(null);
  const [reviewing, setReviewing] = useState<TaxDeclaration | null>(null);
  const [viewing, setViewing] = useState<TaxDeclaration | null>(null);
  return (
    <div className="space-y-4">
      <Alert tone="info" title="Tax rules are your data, not built in">
        PeopleOS does not ship income-tax slabs or rates. Enter each financial year's rule set from the official source and have a second person verify it. TDS suggestions are reviewed and added to a run by payroll staff; nothing is deducted automatically.
      </Alert>
      <Card>
        <CardHeader title="Income-tax rule sets" actions={can('compensation.manage') && <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add rule set</Button>} />
        {sets.error ? <div className="p-4"><Alert>{errText(sets.error)}</Alert></div> : (
          <Table caption="Income-tax rule sets">
            <thead><tr><Th>Year and regime</Th><Th className="hidden md:table-cell">Figures</Th><Th>Verification</Th><Th className="w-40"><span className="sr-only">Actions</span></Th></tr></thead>
            <tbody>
              {sets.isPending ? <SkeletonRows cols={4} rows={2} /> : sets.data?.map((s) => (
                <tr key={s.id}>
                  <Td><p className="font-medium">{s.financialYear} · {TAX_REGIME_LABELS[s.regime]}</p>{s.isDefault && <Badge tone="info">Default</Badge>}</Td>
                  <Td className="hidden max-w-md text-xs text-muted md:table-cell">{describeSet(s)}{s.notes && <p>{s.notes}</p>}</Td>
                  <Td>{s.verificationStatus === 'VERIFIED'
                    ? <><Badge tone="success"><BadgeCheck className="size-3" aria-hidden />Verified</Badge><p className="mt-1 max-w-48 truncate text-xs text-muted" title={s.sourceReference ?? ''}>{s.verifiedBy} · {s.verifiedAt && formatDate(s.verifiedAt.slice(0, 10))}</p></>
                    : <Badge tone="warning"><FileWarning className="size-3" aria-hidden />Unverified</Badge>}</Td>
                  <Td><div className="flex flex-wrap gap-1">
                    {s.verificationStatus === 'UNVERIFIED' && can('compensation.manage') && <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>Edit</Button>}
                    {s.verificationStatus === 'UNVERIFIED' && can('payroll.approve') && <Button size="sm" onClick={() => setVerifying(s)}>Verify</Button>}
                  </div></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {sets.data?.length === 0 && <EmptyState icon={Landmark} title="No rule sets" description="Without a rule set for the year, no TDS is suggested and TDS is entered by hand." />}
      </Card>
      {can('payroll.run') && (
        <Card>
          <CardHeader title="Employee tax declarations" description="Regime choice and declared deductions. Only verified figures are used."
            actions={<Input aria-label="Financial year" className="w-28" value={fy} onChange={(x) => setFy(x.target.value)} />} />
          {decls.error ? <div className="p-4"><Alert>{errText(decls.error)}</Alert></div> : (
            <Table caption="Tax declarations">
              <thead><tr><Th>Employee</Th><Th>Regime</Th><Th className="hidden text-right md:table-cell">Declared deductions</Th><Th>Status</Th><Th className="w-40"><span className="sr-only">Actions</span></Th></tr></thead>
              <tbody>
                {decls.isPending ? <SkeletonRows cols={5} rows={2} /> : decls.data?.map((d) => (
                  <tr key={d.id}>
                    <Td><p className="font-medium">{d.employee.fullName}</p><p className="text-xs text-muted">{d.employee.employeeCode}</p></Td>
                    <Td>{TAX_REGIME_LABELS[d.regime]}</Td>
                    <Td className="hidden text-right tabular-nums md:table-cell">{formatPaise(d.deductions.reduce((a, x) => a + x.amount, 0))}</Td>
                    <Td><Badge tone={DECL_TONE[d.status]}>{DECL_LABEL[d.status]}</Badge>{d.reviewedBy && <p className="text-xs text-muted">{d.reviewedBy}</p>}</Td>
                    <Td><div className="flex flex-wrap gap-1">
                      {d.status === 'SUBMITTED' && <Button size="sm" onClick={() => setReviewing(d)}>Review</Button>}
                      <Button size="sm" variant="ghost" onClick={() => setViewing(d)}>Worksheet</Button>
                    </div></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {decls.data?.length === 0 && <p className="p-4 text-sm text-muted">No declarations for {fy}. Employees submit them from My payslips → Income tax.</p>}
        </Card>
      )}
      {editing && <RuleSetDialog existing={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {verifying && <VerifySetDialog s={verifying} onClose={() => setVerifying(null)} />}
      {reviewing && <ReviewDialog d={reviewing} onClose={() => setReviewing(null)} />}
      {viewing && <WorksheetDialog employeeId={viewing.employee.id} period={currentPeriod()} title={`Worksheet · ${viewing.employee.fullName}`} onClose={() => setViewing(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- Payroll run: TDS suggestions
export function TdsSuggestionsDialog({ runId, period, onClose }: { runId: string; period: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isPending, error } = useQuery({ queryKey: ['tds', runId], queryFn: () => api<TdsSuggestion[]>(`/api/payroll/runs/${runId}/tds`) });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [ws, setWs] = useState<TdsSuggestion | null>(null);
  const usable = data?.filter((s) => s.suggestedMonthlyTds !== null) ?? [];
  const m = useSubmit(() => api<{ applied: number; noTaxDue: number; skipped: { employeeId: string; reason: string }[] }>(`/api/payroll/runs/${runId}/tds/apply`, { method: 'POST', body: { employeeIds: [...picked] } }),
    async (r) => {
      await qc.invalidateQueries({ queryKey: ['payroll-run', runId] });
      await qc.invalidateQueries({ queryKey: ['tds', runId] });
      const parts = [`TDS set for ${r.applied - r.noTaxDue} employee(s)`];
      if (r.noTaxDue) parts.push(`${r.noTaxDue} with no tax due (no TDS line)`);
      if (r.skipped.length) parts.push(`${r.skipped.length} skipped: ${r.skipped[0]!.reason}`);
      toast(r.skipped.length ? 'error' : 'success', `${parts.join('; ')}. Recalculate the run.`);
      setPicked(new Set());
    });
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Dialog open onClose={onClose} size="lg" title="TDS suggestions" description={`From the income-tax worksheet for ${period}. Applying replaces each chosen employee's TDS adjustment in this run.`}
      footer={<><Button onClick={onClose}>Close</Button><Button variant="primary" disabled={!picked.size} loading={m.isPending} onClick={() => m.mutate()}>Apply to {picked.size} employee{picked.size === 1 ? '' : 's'}</Button></>}>
      <div className="space-y-3">
        {m.error && <Alert>{m.error}</Alert>}
        {error ? <Alert>{errText(error)}</Alert> : isPending ? <Skeleton className="h-48" /> : data.length === 0 ? (
          <p className="text-sm text-muted">Calculate the run first; suggestions are made for employees in it.</p>
        ) : (
          <>
            <Checkbox label={`Select all ${usable.length} with a suggestion`} checked={usable.length > 0 && usable.every((s) => picked.has(s.employee.id))}
              onChange={(x) => setPicked(x.target.checked ? new Set(usable.map((s) => s.employee.id)) : new Set())} />
            <Table caption="TDS suggestions">
              <thead><tr><Th className="w-8"><span className="sr-only">Select</span></Th><Th>Employee</Th><Th className="hidden text-right sm:table-cell">Annual tax</Th><Th className="text-right">Suggested</Th><Th className="text-right">In run</Th><Th><span className="sr-only">Worksheet</span></Th></tr></thead>
              <tbody>
                {data.map((s) => (
                  <tr key={s.employee.id}>
                    <Td>{s.suggestedMonthlyTds !== null && <input type="checkbox" className="size-4 rounded border-line-strong accent-[var(--pos-primary)]" aria-label={`Select ${s.employee.fullName}`} checked={picked.has(s.employee.id)} onChange={() => toggle(s.employee.id)} />}</Td>
                    <Td><p className="font-medium">{s.employee.fullName}</p>
                      <p className="text-xs text-muted">{s.employee.employeeCode}{s.regime && ` · ${TAX_REGIME_LABELS[s.regime]}`} · declaration {DECL_LABEL[s.declarationStatus].toLowerCase()}</p>
                      {s.blockedReason && <p className="text-xs text-danger">{s.blockedReason}</p>}
                      {s.ruleVerified === false && <p className="text-xs text-warning">Rule set not verified</p>}</Td>
                    <Td className="hidden text-right tabular-nums sm:table-cell">{s.annualTax === null ? '—' : formatPaise(s.annualTax)}</Td>
                    <Td className="text-right font-medium tabular-nums">{s.suggestedMonthlyTds === null ? '—' : formatPaise(s.suggestedMonthlyTds)}</Td>
                    <Td className="text-right tabular-nums">{formatPaise(s.currentTdsAdjustment)}</Td>
                    <Td><Button size="sm" variant="ghost" onClick={() => setWs(s)}>View</Button></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </>
        )}
      </div>
      {ws && <WorksheetDialog employeeId={ws.employee.id} period={period} title={`Worksheet · ${ws.employee.fullName}`} onClose={() => setWs(null)} />}
    </Dialog>
  );
}

// ---------------------------------------------------------------- Employee self-service
export function MyIncomeTax() {
  const qc = useQueryClient();
  const toast = useToast();
  const period = currentPeriod();
  const fy = fyOf(period);
  const decl = useQuery({ queryKey: ['my-tax-declaration', fy], queryFn: () => api<TaxDeclaration | null>(`/api/tax/declarations/mine?fy=${fy}`) });
  const ws = useQuery({ queryKey: ['tax-worksheet', 'mine', period], queryFn: () => api<TaxWorksheet>(`/api/tax/worksheet?period=${period}`) });
  const [editing, setEditing] = useState(false);
  const d = decl.data;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <Card>
        <CardHeader title={`Tax declaration · ${fy}`} description="Choose your regime and declare deductions. Payroll verifies them against your proofs."
          actions={<Button size="sm" variant="primary" onClick={() => setEditing(true)}>{d ? 'Update' : 'Declare'}</Button>} />
        <div className="space-y-3 p-4 text-sm">
          {decl.isPending ? <Skeleton className="h-24" /> : !d ? <p className="text-muted">Not submitted. Until you declare, the company default regime is used with no deductions.</p> : (
            <>
              <div className="flex flex-wrap items-center gap-2"><Badge tone="info">{TAX_REGIME_LABELS[d.regime]}</Badge><Badge tone={DECL_TONE[d.status]}>{DECL_LABEL[d.status]}</Badge></div>
              {d.reviewNote && <Alert tone={d.status === 'REJECTED' ? 'danger' : 'info'} title="Note from payroll">{d.reviewNote}</Alert>}
              <ul className="divide-y divide-line rounded-md border border-line">
                {d.deductions.map((x, i) => <li key={i} className="flex justify-between gap-2 px-3 py-2"><span>Section {x.section}{x.description && <span className="text-muted"> · {x.description}</span>}</span><span className="tabular-nums">{formatPaise(x.amount)}</span></li>)}
                {d.deductions.length === 0 && <li className="px-3 py-2 text-muted">No deductions declared</li>}
                {d.otherIncome > 0 && <li className="flex justify-between px-3 py-2"><span>Other income</span><span className="tabular-nums">{formatPaise(d.otherIncome)}</span></li>}
                {d.previousEmployerIncome > 0 && <li className="flex justify-between px-3 py-2"><span>Previous employer salary / TDS</span><span className="tabular-nums">{formatPaise(d.previousEmployerIncome)} / {formatPaise(d.previousEmployerTds)}</span></li>}
              </ul>
            </>
          )}
        </div>
      </Card>
      <Card>
        <CardHeader title="My tax worksheet" description={`Estimate for ${fy} as of ${period}`} />
        <div className="p-4">{ws.error ? <Alert>{errText(ws.error)}</Alert> : ws.isPending ? <Skeleton className="h-64" /> : <WorksheetView ws={ws.data} />}</div>
      </Card>
      {editing && <DeclarationDialog fy={fy} existing={d ?? null} onClose={() => setEditing(false)} onSaved={async () => {
        await qc.invalidateQueries({ queryKey: ['my-tax-declaration'] });
        await qc.invalidateQueries({ queryKey: ['tax-worksheet'] });
        toast('success', 'Declaration submitted for verification');
        setEditing(false);
      }} />}
    </div>
  );
}

function DeclarationDialog({ fy, existing, onClose, onSaved }: { fy: string; existing: TaxDeclaration | null; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState(() => ({
    regime: (existing?.regime ?? 'NEW') as TaxRegime,
    deductions: existing?.deductions.map((x) => ({ section: x.section, description: x.description ?? '', amount: rupees(x.amount) })) ?? [],
    otherIncome: rupees(existing?.otherIncome ?? 0), previousEmployerIncome: rupees(existing?.previousEmployerIncome ?? 0), previousEmployerTds: rupees(existing?.previousEmployerTds ?? 0),
  }));
  const m = useSubmit(() => api('/api/tax/declarations/mine', { method: 'PUT', body: { financialYear: fy, ...v } }), onSaved);
  const e = m.errors;
  return (
    <Dialog open onClose={onClose} size="lg" title={`Tax declaration · ${fy}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="decl-form" loading={m.isPending}>Submit</Button></>}>
      <form id="decl-form" noValidate className="space-y-4" onSubmit={(ev) => { ev.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        {existing?.status === 'VERIFIED' && <Alert tone="info">Your declaration is verified. Changing it sends it back to payroll for verification.</Alert>}
        <Field label="Tax regime" error={e.regime}>{(p) => (
          <Select {...p} value={v.regime} onChange={(x) => setV({ ...v, regime: x.target.value as TaxRegime })}>
            <option value="NEW">{TAX_REGIME_LABELS.NEW}</option><option value="OLD">{TAX_REGIME_LABELS.OLD}</option>
          </Select>)}
        </Field>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[13px] font-medium">Deductions (₹ for the year)</legend>
          {v.deductions.map((dd, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
              <Input aria-label={`Deduction ${i + 1} section`} placeholder="Section, e.g. 80C" className="w-32" value={dd.section} onChange={(x) => setV({ ...v, deductions: v.deductions.map((y, j) => (j === i ? { ...y, section: x.target.value } : y)) })} />
              <Input aria-label={`Deduction ${i + 1} description`} placeholder="What it is" className="min-w-0 flex-1" value={dd.description} onChange={(x) => setV({ ...v, deductions: v.deductions.map((y, j) => (j === i ? { ...y, description: x.target.value } : y)) })} />
              <Input aria-label={`Deduction ${i + 1} amount`} placeholder="Amount" className="w-32" inputMode="decimal" value={dd.amount} onChange={(x) => setV({ ...v, deductions: v.deductions.map((y, j) => (j === i ? { ...y, amount: x.target.value } : y)) })} />
              <IconButton label={`Remove deduction ${i + 1}`} onClick={() => setV({ ...v, deductions: v.deductions.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></IconButton>
              {(e[`deductions.${i}.section`] || e[`deductions.${i}.amount`]) && <p className="w-full text-xs text-danger" role="alert">{e[`deductions.${i}.section`] ?? e[`deductions.${i}.amount`]}</p>}
            </div>
          ))}
          <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setV({ ...v, deductions: [...v.deductions, { section: '', description: '', amount: '' }] })}>Add deduction</Button>
          <p className="text-xs text-muted">Which sections count depends on the regime and the company's verified rules. Keep proofs ready for payroll.</p>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Other income (₹)" error={e.otherIncome}>{(p) => <Input {...p} inputMode="decimal" value={v.otherIncome} onChange={(x) => setV({ ...v, otherIncome: x.target.value })} />}</Field>
          <Field label="Previous employer salary (₹)" error={e.previousEmployerIncome} hint="This financial year">{(p) => <Input {...p} inputMode="decimal" value={v.previousEmployerIncome} onChange={(x) => setV({ ...v, previousEmployerIncome: x.target.value })} />}</Field>
          <Field label="TDS by previous employer (₹)" error={e.previousEmployerTds}>{(p) => <Input {...p} inputMode="decimal" value={v.previousEmployerTds} onChange={(x) => setV({ ...v, previousEmployerTds: x.target.value })} />}</Field>
        </div>
      </form>
    </Dialog>
  );
}
