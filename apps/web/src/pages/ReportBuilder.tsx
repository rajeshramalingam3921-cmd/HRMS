import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Eye, FileSpreadsheet, FileText, FolderOpen, Save, Share2, Table2, Trash2 } from 'lucide-react';
import {
  EMPLOYEE_STATUSES, EMPLOYEE_STATUS_LABELS, EMPLOYMENT_TYPES, EMPLOYMENT_TYPE_LABELS,
  type ReportBuilderDefinition, type ReportFormat, type ReportResult, type ReportSourceInfo, type SavedReport,
} from '@peopleos/shared';
import { api, downloadFile } from '../lib/api';
import { errText, useSubmit } from '../lib/forms';
import { useOrgLookups } from '../lib/hooks';
import { formatDate, formatNumber } from '../lib/format';
import { Button, IconButton } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { ConfirmDialog, Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Checkbox, Field, Input, Select } from '../components/ui/Form';
import { Table, Td, Th } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';

/** A definition being edited, plus the saved report it came from (if any). */
export interface BuilderState {
  definition: ReportBuilderDefinition;
  saved: { id: string; name: string; shared: boolean; mine: boolean } | null;
}

const FORMAT_LABEL: Record<ReportFormat, string> = { csv: 'CSV', xlsx: 'Excel', pdf: 'PDF' };
const emptyDef = (source: ReportSourceInfo): ReportBuilderDefinition => ({
  source: source.id, columns: source.columns.slice(0, 4).map((c) => c.key), filters: {}, groupBy: null, sortBy: null, sortDir: 'asc',
});
const exportUrl = (def: ReportBuilderDefinition, format: ReportFormat) => `/api/report-builder/export?format=${format}&def=${encodeURIComponent(JSON.stringify(def))}`;
const fileName = (name: string, format: ReportFormat) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${format}`;

function useSources() {
  return useQuery({ queryKey: ['report-builder', 'sources'], queryFn: () => api<ReportSourceInfo[]>('/api/report-builder/sources') });
}

function cell(c: ReportResult['columns'][number], v: ReportResult['rows'][number][number]) {
  if (v === null) return <span className="text-muted">—</span>;
  if (c.type === 'boolean') return v ? 'Yes' : 'No';
  if (c.type === 'date') return formatDate(String(v));
  if (c.type === 'money') return `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (c.type === 'number') return formatNumber(Number(v));
  return String(v);
}

function ExportButtons({ onExport, pending }: { onExport: (f: ReportFormat) => void; pending: ReportFormat | undefined }) {
  return (
    <div className="flex flex-wrap gap-2">
      {(['xlsx', 'pdf', 'csv'] as const).map((f) => (
        <Button key={f} size="sm" icon={f === 'xlsx' ? <FileSpreadsheet className="size-4" /> : f === 'pdf' ? <FileText className="size-4" /> : <Download className="size-4" />}
          loading={pending === f} onClick={() => onExport(f)}>{FORMAT_LABEL[f]}</Button>
      ))}
    </div>
  );
}

function SaveDialog({ state, onClose, onSaved }: { state: BuilderState; onClose: () => void; onSaved: (s: BuilderState['saved']) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const own = state.saved?.mine ? state.saved : null;
  const [name, setName] = useState(own?.name ?? '');
  const [shared, setShared] = useState(own?.shared ?? false);
  const [asNew, setAsNew] = useState(!own);
  const m = useSubmit(async () => {
    const body = { name, shared, definition: state.definition };
    if (own && !asNew) { await api(`/api/report-builder/saved/${own.id}`, { method: 'PUT', body }); return own.id; }
    return (await api<{ id: string }>('/api/report-builder/saved', { method: 'POST', body })).id;
  }, async (id) => {
    await qc.invalidateQueries({ queryKey: ['report-builder', 'saved'] });
    toast('success', 'Report saved');
    onSaved({ id, name: name.trim(), shared, mine: true });
    onClose();
  });
  return (
    <Dialog open onClose={onClose} size="sm" title="Save report" description="Saved reports keep the columns and filters, not the data. Whoever runs one sees only what they are allowed to."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="save-report" loading={m.isPending}>Save</Button></>}>
      <form id="save-report" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        <Field label="Report name" required error={m.errors.name}>{(p) => <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
        <Checkbox label="Share with everyone who can export reports" checked={shared} onChange={(e) => setShared(e.target.checked)} />
        {own && <Checkbox label="Save as a new report" checked={asNew} onChange={(e) => setAsNew(e.target.checked)} />}
      </form>
    </Dialog>
  );
}

export function ReportBuilder({ state, setState }: { state: BuilderState | null; setState: (s: BuilderState) => void }) {
  const toast = useToast();
  const sources = useSources();
  const { departments, branches } = useOrgLookups();
  const [result, setResult] = useState<ReportResult | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!state && sources.data?.length) setState({ definition: emptyDef(sources.data[0]!), saved: null });
  }, [state, sources.data, setState]);
  const def = state?.definition;
  const source = sources.data?.find((s) => s.id === def?.source);
  const update = (patch: Partial<ReportBuilderDefinition>) => { if (state) { setState({ ...state, definition: { ...state.definition, ...patch } }); setResult(null); } };
  const setFilter = (patch: Partial<ReportBuilderDefinition['filters']>) => def && update({ filters: { ...def.filters, ...patch } });
  const chosen = useMemo(() => source?.columns.filter((c) => def?.columns.includes(c.key)) ?? [], [source, def]);
  // The definition the server receives: columns in the source's order, grouping and sorting only on chosen columns.
  const clean = (): ReportBuilderDefinition | null => def ? {
    ...def, columns: chosen.map((c) => c.key),
    groupBy: def.groupBy && chosen.some((c) => c.key === def.groupBy) ? def.groupBy : null,
    sortBy: def.sortBy && chosen.some((c) => c.key === def.sortBy) ? def.sortBy : null,
  } : null;

  const preview = useSubmit(() => api<ReportResult>('/api/report-builder/preview', { method: 'POST', body: clean() }), (r) => setResult(r));
  const exp = useSubmit((f: ReportFormat) => downloadFile(exportUrl(clean()!, f), fileName(state?.saved?.name ?? source?.label ?? 'report', f)),
    (_r, f) => toast('success', `${FORMAT_LABEL[f]} file downloaded`));

  if (sources.error) return <Alert>{errText(sources.error)}</Alert>;
  if (sources.isPending || !def) return <Skeleton className="h-96" />;
  if (!sources.data.length) return <Card><EmptyState icon={Table2} title="No data available" description="Your role cannot build reports from any data set." /></Card>;
  if (!source) return <Alert>This report uses data you cannot access.</Alert>;
  const groupable = chosen.filter((c) => c.groupable);
  const hidden = def.columns.filter((k) => !source.columns.some((c) => c.key === k)).length;
  const fieldErr = (k: string) => preview.errors[k] ?? exp.errors[k];

  return (
    <div className="grid gap-5 xl:grid-cols-[22rem_1fr]">
      <Card>
        <CardHeader title={state?.saved ? state.saved.name : 'New report'} description={state?.saved && !state.saved.mine ? 'Shared with you. Save a copy to keep your changes.' : 'Choose data, columns and filters.'} />
        <div className="space-y-5 p-5">
          <Field label="Data">{(p) => (
            <Select {...p} value={def.source} onChange={(e) => { const s = sources.data.find((x) => x.id === e.target.value)!; setState({ definition: emptyDef(s), saved: null }); setResult(null); }}>
              {sources.data.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </Select>)}
          </Field>
          <p className="-mt-3 text-xs text-muted">{source.description}</p>

          <fieldset>
            <legend className="mb-2 text-sm font-medium">Columns <span className="font-normal text-muted">({chosen.length} of {source.columns.length})</span></legend>
            {fieldErr('columns') && <p className="mb-2 text-xs text-danger">{fieldErr('columns')}</p>}
            <div className="grid max-h-64 grid-cols-1 gap-1.5 overflow-y-auto rounded-[var(--radius-control)] border border-line p-3 sm:grid-cols-2 xl:grid-cols-1">
              {source.columns.map((c) => (
                <Checkbox key={c.key} label={c.label} checked={def.columns.includes(c.key)}
                  onChange={(e) => update({ columns: e.target.checked ? [...def.columns, c.key] : def.columns.filter((k) => k !== c.key) })} />
              ))}
            </div>
            <p className="mt-1.5 text-xs text-muted">Only columns your role may see are listed.</p>
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="mb-1 text-sm font-medium">Filters</legend>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
              <Field label="Department">{(p) => (
                <Select {...p} value={def.filters.departmentId ?? ''} onChange={(e) => setFilter({ departmentId: e.target.value || null })}>
                  <option value="">All departments</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>)}
              </Field>
              <Field label="Branch">{(p) => (
                <Select {...p} value={def.filters.branchId ?? ''} onChange={(e) => setFilter({ branchId: e.target.value || null })}>
                  <option value="">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>)}
              </Field>
              <Field label="Employee status">{(p) => (
                <Select {...p} value={def.filters.employeeStatus?.[0] ?? ''} onChange={(e) => setFilter({ employeeStatus: e.target.value ? [e.target.value as (typeof EMPLOYEE_STATUSES)[number]] : undefined })}>
                  <option value="">Any status</option>{EMPLOYEE_STATUSES.map((s) => <option key={s} value={s}>{EMPLOYEE_STATUS_LABELS[s]}</option>)}
                </Select>)}
              </Field>
              <Field label="Employment type">{(p) => (
                <Select {...p} value={def.filters.employmentType ?? ''} onChange={(e) => setFilter({ employmentType: (e.target.value || null) as ReportBuilderDefinition['filters']['employmentType'] })}>
                  <option value="">Any type</option>{EMPLOYMENT_TYPES.map((s) => <option key={s} value={s}>{EMPLOYMENT_TYPE_LABELS[s]}</option>)}
                </Select>)}
              </Field>
              {source.statusOptions.length > 0 && (
                <Field label={`${source.label} status`} error={fieldErr('filters.status')}>{(p) => (
                  <Select {...p} value={def.filters.status ?? ''} onChange={(e) => setFilter({ status: e.target.value || null })}>
                    <option value="">Any</option>{source.statusOptions.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </Select>)}
                </Field>
              )}
            </div>
            <p className="text-xs font-medium">{source.dateFilterLabel}</p>
            <div className="grid grid-cols-2 gap-3">
              <Field label="From" error={fieldErr('filters.from')}>{(p) => <Input {...p} type="date" value={def.filters.from ?? ''} onChange={(e) => setFilter({ from: e.target.value || null })} />}</Field>
              <Field label="To" error={fieldErr('filters.to')}>{(p) => <Input {...p} type="date" value={def.filters.to ?? ''} onChange={(e) => setFilter({ to: e.target.value || null })} />}</Field>
            </div>
          </fieldset>

          <fieldset className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
            <legend className="mb-1 text-sm font-medium">Layout</legend>
            <Field label="Group by" error={fieldErr('groupBy')} hint={groupable.length ? 'Shows a count per value, with totals for numbers' : 'Choose a column such as Department to group'}>{(p) => (
              <Select {...p} value={def.groupBy ?? ''} disabled={!groupable.length} onChange={(e) => update({ groupBy: e.target.value || null })}>
                <option value="">No grouping</option>{groupable.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </Select>)}
            </Field>
            <div className="grid grid-cols-[1fr_7rem] gap-2">
              <Field label="Sort by">{(p) => (
                <Select {...p} value={def.sortBy ?? ''} onChange={(e) => update({ sortBy: e.target.value || null })}>
                  <option value="">{def.groupBy ? 'Largest groups first' : 'Employee ID'}</option>
                  {(def.groupBy ? chosen.filter((c) => c.key === def.groupBy) : chosen).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </Select>)}
              </Field>
              <Field label="Order">{(p) => (
                <Select {...p} value={def.sortDir} disabled={!def.sortBy} onChange={(e) => update({ sortDir: e.target.value as 'asc' | 'desc' })}>
                  <option value="asc">Ascending</option><option value="desc">Descending</option>
                </Select>)}
              </Field>
            </div>
          </fieldset>
        </div>
      </Card>

      <Card className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" size="sm" icon={<Eye className="size-4" />} loading={preview.isPending} onClick={() => preview.mutate()}>Preview</Button>
            <Button size="sm" icon={<Save className="size-4" />} onClick={() => setSaving(true)}>Save</Button>
          </div>
          <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-muted">Download</span>
            <ExportButtons pending={exp.isPending ? exp.variables : undefined} onExport={(f) => exp.mutate(f)} />
          </div>
        </div>
        {hidden > 0 && <div className="px-5 pt-4"><Alert tone="info">This saved report has {hidden} column{hidden === 1 ? '' : 's'} your role cannot see. {hidden === 1 ? 'It is' : 'They are'} left out of your preview and downloads.</Alert></div>}
        {(preview.error || exp.error) && <div className="px-5 pt-4"><Alert>{preview.error ?? exp.error}</Alert></div>}
        {result?.omitted.length ? <div className="px-5 pt-4"><Alert tone="info">Left out because your role cannot see them: {result.omitted.join(', ')}.</Alert></div> : null}
        {!result ? (
          <EmptyState icon={Table2} title="Preview your report" description="Preview shows the first 100 rows. Downloads include every row you are allowed to see, up to 10,000." />
        ) : (
          <>
            <p className="px-5 pt-3 text-xs text-muted">{result.truncated ? 'Showing the first 100 rows. The download includes all rows.' : `${formatNumber(result.total)} row${result.total === 1 ? '' : 's'}`}</p>
            <Table caption="Report preview">
              <thead><tr>{result.columns.map((c) => <Th key={c.key} className={c.type === 'number' || c.type === 'money' ? 'text-right' : ''}>{c.label}</Th>)}</tr></thead>
              <tbody>
                {result.rows.map((r, i) => (
                  <tr key={i}>{result.columns.map((c, j) => <Td key={c.key} className={c.type === 'number' || c.type === 'money' ? 'text-right tabular-nums' : 'whitespace-nowrap'}>{cell(c, r[j]!)}</Td>)}</tr>
                ))}
              </tbody>
            </Table>
            {result.rows.length === 0 && <EmptyState icon={Table2} title="No rows" description="Nothing matches these filters." />}
          </>
        )}
      </Card>
      {saving && state && <SaveDialog state={{ ...state, definition: clean()! }} onClose={() => setSaving(false)} onSaved={(saved) => setState({ definition: clean()!, saved })} />}
    </div>
  );
}

export function SavedReports({ onOpen }: { onOpen: (s: BuilderState) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data, isPending, error } = useQuery({ queryKey: ['report-builder', 'saved'], queryFn: () => api<SavedReport[]>('/api/report-builder/saved') });
  const sources = useSources();
  const [deleting, setDeleting] = useState<SavedReport | null>(null);
  const exp = useSubmit(({ r, f }: { r: SavedReport; f: ReportFormat }) => downloadFile(`/api/report-builder/saved/${r.id}/export?format=${f}`, fileName(r.name, f)),
    (_x, { f }) => toast('success', `${FORMAT_LABEL[f]} file downloaded`));
  const del = useSubmit((r: SavedReport) => api(`/api/report-builder/saved/${r.id}`, { method: 'DELETE' }), async () => {
    await qc.invalidateQueries({ queryKey: ['report-builder', 'saved'] }); toast('success', 'Report deleted'); setDeleting(null);
  });
  const label = (id: string) => sources.data?.find((s) => s.id === id)?.label ?? id;
  return (
    <Card>
      <CardHeader title="Saved reports" description="Your reports and those shared with you. Each run uses your own permissions." />
      {exp.error && <div className="px-5 pt-4"><Alert>{exp.error}</Alert></div>}
      {error ? <div className="p-5"><Alert>{errText(error)}</Alert></div> : (
        <Table caption="Saved reports">
          <thead><tr><Th>Report</Th><Th className="hidden md:table-cell">Data</Th><Th className="hidden md:table-cell">Updated</Th><Th className="text-right">Actions</Th></tr></thead>
          <tbody>
            {isPending ? <tr><td colSpan={4} className="p-4"><Skeleton className="h-10" /></td></tr> : data?.map((r) => (
              <tr key={r.id}>
                <Td><p className="font-medium">{r.name}</p>
                  <p className="flex items-center gap-1.5 text-xs text-muted">{r.definition.columns.length} columns{r.shared && <Badge tone="info"><Share2 className="mr-1 inline size-3" aria-hidden />Shared</Badge>}{!r.mine && r.createdBy && <span>by {r.createdBy}</span>}</p></Td>
                <Td className="hidden md:table-cell">{label(r.definition.source)}</Td>
                <Td className="hidden md:table-cell">{formatDate(r.updatedAt.slice(0, 10))}</Td>
                <Td><div className="flex flex-wrap justify-end gap-1.5">
                  <Button size="sm" variant="ghost" icon={<FolderOpen className="size-4" />} onClick={() => onOpen({ definition: r.definition, saved: { id: r.id, name: r.name, shared: r.shared, mine: r.mine } })}>Open</Button>
                  {(['xlsx', 'pdf', 'csv'] as const).map((f) => (
                    <Button key={f} size="sm" loading={exp.isPending && exp.variables?.r.id === r.id && exp.variables.f === f} onClick={() => exp.mutate({ r, f })}
                      aria-label={`Download ${r.name} as ${FORMAT_LABEL[f]}`}>{FORMAT_LABEL[f]}</Button>
                  ))}
                  {r.mine && <IconButton label={`Delete ${r.name}`} onClick={() => setDeleting(r)}><Trash2 className="size-4" /></IconButton>}
                </div></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {data?.length === 0 && <EmptyState icon={FolderOpen} title="No saved reports" description="Build a report and save it to run it again later or share it." />}
      <ConfirmDialog open={!!deleting} onCancel={() => setDeleting(null)} onConfirm={() => deleting && del.mutate(deleting)} loading={del.isPending} danger
        title="Delete this saved report?" confirmLabel="Delete" message={deleting && <>“{deleting.name}” will be removed{deleting.shared ? ' for everyone it is shared with' : ''}. Files already downloaded are not affected.</>} />
    </Card>
  );
}
