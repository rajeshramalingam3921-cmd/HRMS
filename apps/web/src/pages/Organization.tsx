import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Network, Pencil, Plus, Tag } from 'lucide-react';
import type { Branch, Department, Designation } from '@peopleos/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatNumber } from '../lib/format';
import { Button, IconButton } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState } from '../components/ui/Feedback';
import { Checkbox, Field, Input, Select } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';

type Kind = 'departments' | 'branches' | 'designations';
type Row = Department | Branch | Designation;
const LABELS: Record<Kind, { singular: string; plural: string; icon: typeof Network; filterKey?: string }> = {
  departments: { singular: 'department', plural: 'Departments', icon: Network, filterKey: 'departmentId' },
  branches: { singular: 'location', plural: 'Locations', icon: Building2, filterKey: 'branchId' },
  designations: { singular: 'designation', plural: 'Designations', icon: Tag },
};

function OrgDialog({ kind, row, departments, onClose }: { kind: Kind; row: Row | null; departments: Department[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const r = row as (Partial<Department & Branch & Designation>) | null;
  const [v, setV] = useState({
    name: r?.name ?? '', code: r?.code ?? '', title: r?.title ?? '', city: r?.city ?? '', state: r?.state ?? '',
    parentId: r?.parentId ?? '', level: r?.level != null ? String(r.level) : '', isActive: r?.isActive ?? true,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = kind === 'designations'
        ? { title: v.title, level: v.level === '' ? null : Number(v.level), isActive: v.isActive }
        : kind === 'branches'
          ? { name: v.name, code: v.code, city: v.city, state: v.state, isActive: v.isActive }
          : { name: v.name, code: v.code, parentId: v.parentId || null, isActive: v.isActive };
      return row ? api(`/api/${kind}/${row.id}`, { method: 'PATCH', body }) : api(`/api/${kind}`, { method: 'POST', body });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: [kind] });
      toast('success', `${LABELS[kind].singular[0]!.toUpperCase()}${LABELS[kind].singular.slice(1)} ${row ? 'updated' : 'created'}`);
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError('Could not save.');
    },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(null); save.mutate(); };
  const upd = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((s) => ({ ...s, [k]: e.target.value }));

  return (
    <Dialog open onClose={onClose} title={`${row ? 'Edit' : 'Add'} ${LABELS[kind].singular}`} footer={
      <>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" form="org-form" loading={save.isPending}>{row ? 'Save' : 'Create'}</Button>
      </>
    }>
      <form id="org-form" onSubmit={submit} noValidate className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {kind === 'designations' ? (
          <>
            <Field label="Title" required error={errors.title}>{(p) => <Input {...p} value={v.title} onChange={upd('title')} maxLength={120} autoFocus />}</Field>
            <Field label="Level" error={errors.level} hint="Optional grade, 0–50">{(p) => <Input {...p} type="number" min={0} max={50} value={v.level} onChange={upd('level')} />}</Field>
          </>
        ) : (
          <div className="grid gap-4 sm:grid-cols-[1fr_140px]">
            <Field label="Name" required error={errors.name}>{(p) => <Input {...p} value={v.name} onChange={upd('name')} maxLength={120} autoFocus />}</Field>
            <Field label="Code" required error={errors.code}>{(p) => <Input {...p} value={v.code} onChange={upd('code')} maxLength={20} />}</Field>
          </div>
        )}
        {kind === 'branches' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="City" error={errors.city}>{(p) => <Input {...p} value={v.city} onChange={upd('city')} maxLength={80} />}</Field>
            <Field label="State" error={errors.state}>{(p) => <Input {...p} value={v.state} onChange={upd('state')} maxLength={80} />}</Field>
          </div>
        )}
        {kind === 'departments' && (
          <Field label="Parent department" error={errors.parentId}>{(p) => (
            <Select {...p} value={v.parentId} onChange={upd('parentId')}>
              <option value="">None (top level)</option>
              {departments.filter((d) => d.id !== row?.id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>)}
          </Field>
        )}
        <Checkbox label="Active (available for new assignments)" checked={v.isActive} onChange={(e) => setV((s) => ({ ...s, isActive: e.target.checked }))} />
      </form>
    </Dialog>
  );
}

export function OrganizationPage() {
  const { can } = useAuth();
  const [kind, setKind] = useState<Kind>('departments');
  const [editing, setEditing] = useState<Row | null | 'new'>(null);
  const q = useQuery({ queryKey: [kind], queryFn: () => api<Row[]>(`/api/${kind}`) });
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<Department[]>('/api/departments') });
  const manage = can('org.manage');
  const L = LABELS[kind];
  const parentName = (id: string | null) => depts.data?.find((d) => d.id === id)?.name;

  return (
    <>
      <PageHeader title="Organization" description="Departments, locations and designations used across employee records"
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Organization' }]}
        actions={manage && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add {L.singular}</Button>} />
      <div role="tablist" aria-label="Organization structure" className="mb-4 inline-flex rounded-[var(--radius-control)] border border-line bg-surface p-1">
        {(Object.keys(LABELS) as Kind[]).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${kind === k ? 'bg-primary text-on-primary' : 'text-muted hover:text-ink'}`}>
            {LABELS[k].plural}
          </button>
        ))}
      </div>
      <Card>
        {q.error ? <div className="p-4"><Alert>{(q.error as Error).message}</Alert></div> : (
          <Table caption={L.plural}>
            <thead>
              <tr>
                <Th>{kind === 'designations' ? 'Title' : 'Name'}</Th>
                {kind !== 'designations' && <Th>Code</Th>}
                {kind === 'departments' && <Th className="hidden md:table-cell">Parent</Th>}
                {kind === 'branches' && <Th className="hidden md:table-cell">City / State</Th>}
                {kind === 'designations' && <Th>Level</Th>}
                <Th className="text-right">Employees</Th>
                <Th>Status</Th>
                {manage && <Th className="w-12"><span className="sr-only">Actions</span></Th>}
              </tr>
            </thead>
            <tbody>
              {q.isPending ? <SkeletonRows cols={manage ? 6 : 5} rows={4} /> : q.data?.map((row) => {
                const r = row as Partial<Department & Branch & Designation> & Row;
                return (
                  <tr key={r.id} className="hover:bg-surface-2">
                    <Td className="font-medium">{r.name ?? r.title}</Td>
                    {kind !== 'designations' && <Td className="text-muted">{r.code}</Td>}
                    {kind === 'departments' && <Td className="hidden text-muted md:table-cell">{parentName(r.parentId ?? null) ?? '—'}</Td>}
                    {kind === 'branches' && <Td className="hidden text-muted md:table-cell">{[r.city, r.state].filter(Boolean).join(', ') || '—'}</Td>}
                    {kind === 'designations' && <Td className="text-muted">{r.level ?? '—'}</Td>}
                    <Td className="text-right tabular-nums">
                      {L.filterKey && r.employeeCount > 0 ? <Link to={`/employees?${L.filterKey}=${r.id}`} className="hover:underline">{formatNumber(r.employeeCount)}</Link> : formatNumber(r.employeeCount)}
                    </Td>
                    <Td>{r.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                    {manage && <Td><IconButton label={`Edit ${r.name ?? r.title}`} onClick={() => setEditing(row)}><Pencil className="size-4" /></IconButton></Td>}
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        {q.data?.length === 0 && <EmptyState icon={L.icon} title={`No ${L.plural.toLowerCase()} yet`}
          action={manage ? <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add {L.singular}</Button> : undefined} />}
      </Card>
      {editing && <OrgDialog kind={kind} row={editing === 'new' ? null : editing} departments={depts.data ?? []} onClose={() => setEditing(null)} />}
    </>
  );
}
