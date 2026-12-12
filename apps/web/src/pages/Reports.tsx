import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Download, ShieldCheck } from 'lucide-react';
import type { ReportDefinition } from '@peopleos/shared';
import { api, downloadFile } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errText, useSubmit } from '../lib/forms';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { Alert, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Field, Input, Select } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { TabPanel, Tabs, useUrlTab, type TabDef } from '../components/ui/Tabs';
import { ReportBuilder, SavedReports, type BuilderState } from './ReportBuilder';
import { useToast } from '../components/ui/Toast';

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => `${today().slice(0, 8)}01`;

function ReportCard({ report }: { report: ReportDefinition }) {
  const toast = useToast();
  const year = new Date().getFullYear();
  const [f, setF] = useState({ year: String(year), from: monthStart(), to: today() });
  const query = report.params === 'year' ? `?year=${f.year}` : report.params === 'range' ? `?from=${f.from}&to=${f.to}` : '';
  const m = useSubmit(() => downloadFile(`/api/reports/${report.id}.csv${query}`, `${report.id}.csv`), () => toast('success', `${report.title} downloaded`));
  const id = `rep-${report.id}`;
  return (
    <Card className="flex flex-col">
      <CardHeader title={report.title} description={report.description} />
      <form noValidate className="mt-auto flex flex-wrap items-end gap-3 px-5 pb-5 pt-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }} aria-label={report.title}>
        {report.params === 'year' && (
          <Field label="Year" className="w-28">{(p) => <Select {...p} value={f.year} onChange={(e) => setF({ ...f, year: e.target.value })}>
            {[year + 1, year, year - 1, year - 2, year - 3].map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>}</Field>
        )}
        {report.params === 'range' && (
          <>
            <Field label="From" error={m.errors.from} className="w-40">{(p) => <Input {...p} type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />}</Field>
            <Field label="To" error={m.errors.to} className="w-40">{(p) => <Input {...p} type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />}</Field>
          </>
        )}
        <Button type="submit" variant="primary" icon={<Download className="size-4" />} loading={m.isPending} id={id}>Download CSV</Button>
        {m.error && !Object.keys(m.errors).length && <div className="w-full"><Alert>{m.error}</Alert></div>}
      </form>
    </Card>
  );
}

type ReportsTab = 'builder' | 'saved' | 'standard';
const TABS: TabDef<ReportsTab>[] = [{ id: 'builder', label: 'Report builder' }, { id: 'saved', label: 'Saved reports' }, { id: 'standard', label: 'Standard reports' }];

function StandardReports() {
  const { can } = useAuth();
  const { data, isPending, error } = useQuery({ queryKey: ['reports'], queryFn: () => api<ReportDefinition[]>('/api/reports') });
  return (
    <>
      <div className="mb-5">
        <Alert tone="info" title="Exports are logged">
          Every download is recorded in the audit log with its filters and row count.
          {can('employee.sensitive.read') ? ' The headcount report includes personal contact details because your role may view them — handle the file accordingly.' : ' Personal contact details are left out of the headcount report for your role.'}
        </Alert>
      </div>
      {error ? <Alert>{errText(error)}</Alert> : isPending ? <div className="grid gap-5 md:grid-cols-2"><Skeleton className="h-44" /><Skeleton className="h-44" /></div>
        : !data.length ? <Card><EmptyState icon={BarChart3} title="No reports available" description="Your role does not include any report exports." /></Card>
          : <div className="grid gap-5 md:grid-cols-2">{data.map((r) => <ReportCard key={r.id} report={r} />)}</div>}
    </>
  );
}

export function ReportsPage() {
  const [tab, setTab] = useUrlTab(TABS, 'builder');
  const [builder, setBuilder] = useState<BuilderState | null>(null);
  return (
    <>
      <PageHeader title="Reports" description="Build, save and download reports as Excel, PDF or CSV. Every report contains only the people, records and fields you are allowed to see, and every download is logged."
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Reports' }]} />
      <Tabs tabs={TABS} active={tab} onChange={setTab} label="Report sections" />
      <TabPanel id={tab}>
        {tab === 'builder' && <ReportBuilder state={builder} setState={setBuilder} />}
        {tab === 'saved' && <SavedReports onOpen={(s) => { setBuilder(s); setTab('builder'); }} />}
        {tab === 'standard' && <StandardReports />}
      </TabPanel>
      <p className="mt-5 flex items-center gap-2 text-xs text-muted"><ShieldCheck className="size-4" aria-hidden />Values that look like spreadsheet formulas are escaped so they open as plain text.</p>
    </>
  );
}
