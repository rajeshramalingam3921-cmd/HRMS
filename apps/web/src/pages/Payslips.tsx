import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { FileText, Printer, ReceiptText } from 'lucide-react';
import { formatPaise, type Payslip, type PayslipListItem, type SettlementDetail } from '@peopleos/shared';
import { api } from '../lib/api';
import { formatDate, formatDateTime } from '../lib/format';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Alert, EmptyState, Skeleton } from '../components/ui/Feedback';
import { PageHeader } from '../components/ui/PageHeader';
import { SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { TabPanel, Tabs, useUrlTab, type TabDef } from '../components/ui/Tabs';
import { periodLabel } from './Payroll';
import { MyIncomeTax } from './IncomeTax';
import { MySettlement } from './Settlements';

type SlipTab = 'payslips' | 'tax' | 'settlement';
export function PayslipsPage() {
  const fnf = useQuery({ queryKey: ['my-settlement'], queryFn: () => api<SettlementDetail | null>('/api/settlements/mine') });
  const tabs: TabDef<SlipTab>[] = [{ id: 'payslips', label: 'Payslips' }, { id: 'tax', label: 'Income tax' }, ...(fnf.data ? [{ id: 'settlement' as const, label: 'Final settlement' }] : [])];
  const [tab, setTab] = useUrlTab(tabs, 'payslips');
  return (
    <>
      <PageHeader title="My payslips" description="Published once payroll for the month is locked" crumbs={[{ label: 'Home', to: '/' }, { label: 'Payslips' }]} />
      <Tabs tabs={tabs} active={tab} onChange={setTab} label="Pay sections" />
      <TabPanel id={tab}>{tab === 'tax' ? <MyIncomeTax /> : tab === 'settlement' && fnf.data ? <MySettlement s={fnf.data} /> : <PayslipList />}</TabPanel>
    </>
  );
}

function PayslipList() {
  const { data, isPending, error } = useQuery({ queryKey: ['payslips'], queryFn: () => api<PayslipListItem[]>('/api/payslips') });
  return (
    <>
      <Card>
        {error ? <div className="p-4"><Alert>{(error as Error).message}</Alert></div> : (
          <Table caption="Payslips">
            <thead><tr><Th>Month</Th><Th className="text-right">Gross</Th><Th className="text-right">Net pay</Th><Th className="hidden md:table-cell">Published</Th></tr></thead>
            <tbody>
              {isPending ? <SkeletonRows cols={4} rows={3} /> : data?.map((p) => (
                <tr key={p.id} className="hover:bg-surface-2">
                  <Td><Link to={`/payslips/${p.id}`} className="font-medium text-ink underline-offset-2 hover:underline">{periodLabel(p.period)}</Link></Td>
                  <Td className="text-right tabular-nums">{formatPaise(p.gross)}</Td>
                  <Td className="text-right font-medium tabular-nums">{formatPaise(p.net)}</Td>
                  <Td className="hidden text-muted md:table-cell">{p.lockedAt ? formatDateTime(p.lockedAt) : '—'}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {data?.length === 0 && <EmptyState icon={ReceiptText} title="No payslips yet" description="Payslips appear here when payroll for a month is locked." />}
      </Card>
    </>
  );
}

export function PayslipPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { data: p, isPending, error } = useQuery({ queryKey: ['payslip', id], queryFn: () => api<Payslip>(`/api/payslips/${id}`) });
  if (error) return <Card><EmptyState icon={FileText} title="Payslip not available" description={(error as Error).message} action={<Button onClick={() => navigate('/payslips')}>Back</Button>} /></Card>;
  if (isPending) return <Skeleton className="h-96" />;
  const earnings = p.lines.filter((l) => l.kind === 'EARNING');
  const deductions = p.lines.filter((l) => l.kind === 'DEDUCTION');
  const employer = p.lines.filter((l) => l.kind === 'EMPLOYER');
  return (
    <>
      <div className="print:hidden">
        <PageHeader title={`Payslip · ${periodLabel(p.period)}`} crumbs={[{ label: 'Home', to: '/' }, { label: 'Payslips', to: '/payslips' }, { label: periodLabel(p.period) }]}
          actions={<Button icon={<Printer className="size-4" />} onClick={() => window.print()}>Print / save as PDF</Button>} />
      </div>
      <Card className="relative mx-auto max-w-3xl overflow-hidden print:border-0 print:shadow-none">
        {(p.company.isDemo || p.usesUnverifiedRules || p.status !== 'LOCKED') && (
          <div className="border-b border-line bg-warning-soft px-6 py-2 text-xs font-medium text-warning">
            {p.company.isDemo ? 'SAMPLE — demo company data, not a real payslip. ' : ''}{p.usesUnverifiedRules ? 'Calculated with statutory rules that were not verified. ' : ''}{p.status !== 'LOCKED' ? `Run status: ${p.status.toLowerCase()} — not final.` : ''}
          </div>
        )}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line p-6">
          <div>
            <p className="text-lg font-semibold">{p.company.legalName ?? p.company.name}</p>
            <p className="text-sm text-muted">Payslip for {periodLabel(p.period)}</p>
          </div>
          <div className="text-right">
            <p className="text-xs text-muted">Net pay</p>
            <p className="text-2xl font-semibold tabular-nums">{formatPaise(p.net)}</p>
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-4 border-b border-line p-6 text-sm sm:grid-cols-4">
          <div><dt className="text-xs text-muted">Employee</dt><dd className="font-medium">{p.employee.fullName}</dd></div>
          <div><dt className="text-xs text-muted">Employee ID</dt><dd>{p.employee.employeeCode}</dd></div>
          <div><dt className="text-xs text-muted">Designation</dt><dd>{p.employee.designation ?? '—'}</dd></div>
          <div><dt className="text-xs text-muted">Department</dt><dd>{p.employee.department ?? '—'}</dd></div>
          <div><dt className="text-xs text-muted">Date of joining</dt><dd>{formatDate(p.employee.dateOfJoining)}</dd></div>
          <div><dt className="text-xs text-muted">Paid days</dt><dd className="tabular-nums">{p.payableDays} of {p.daysInPeriod}</dd></div>
          <div><dt className="text-xs text-muted">Loss of pay</dt><dd className="tabular-nums">{p.lopDays} days</dd></div>
          <div><dt className="text-xs text-muted">Bank account</dt><dd className="tabular-nums">{p.bankAccountMasked ?? 'Not on file'}</dd></div>
        </dl>
        <div className="grid gap-px bg-line md:grid-cols-2">
          {([['Earnings', earnings, p.gross, 'Gross earnings'], ['Deductions', deductions, p.deductions, 'Total deductions']] as const).map(([title, rows, total, totalLabel]) => (
            <div key={title} className="bg-surface p-6">
              <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted">{title}</h2>
              <table className="w-full text-sm">
                <caption className="sr-only">{title}</caption>
                <tbody>
                  {rows.map((l) => <tr key={l.seq}><td className="py-1">{l.label}</td><td className="py-1 text-right tabular-nums">{formatPaise(l.amount)}</td></tr>)}
                  {rows.length === 0 && <tr><td className="py-1 text-muted">None</td></tr>}
                </tbody>
                <tfoot><tr className="border-t border-line font-semibold"><td className="pt-2">{totalLabel}</td><td className="pt-2 text-right tabular-nums">{formatPaise(total)}</td></tr></tfoot>
              </table>
            </div>
          ))}
        </div>
        {employer.length > 0 && (
          <div className="border-t border-line p-6 text-sm">
            <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted">Employer contributions (not deducted from pay)</h2>
            {employer.map((l) => <p key={l.seq} className="flex justify-between py-0.5"><span>{l.label}</span><span className="tabular-nums">{formatPaise(l.amount)}</span></p>)}
          </div>
        )}
        <p className="border-t border-line px-6 py-4 text-xs text-muted">Computer-generated payslip from PeopleOS. Figures come from the locked payroll calculation ledger.</p>
      </Card>
    </>
  );
}
