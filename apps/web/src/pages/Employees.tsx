import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { FilterX, Plus, Search, Users } from 'lucide-react';
import {
  EMPLOYEE_STATUS_LABELS, EMPLOYEE_STATUSES, EMPLOYMENT_TYPE_LABELS, EMPLOYMENT_TYPES,
  type EmployeeSummary, type Paginated,
} from '@peopleos/shared';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, initials } from '../lib/format';
import { useOrgLookups } from '../lib/hooks';
import { StatusBadge } from '../components/StatusBadge';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Alert, EmptyState } from '../components/ui/Feedback';
import { Input, Select } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { Pagination, SkeletonRows, Table, Td, Th } from '../components/ui/Table';

const FILTER_KEYS = ['search', 'departmentId', 'branchId', 'status', 'employmentType'] as const;

export function EmployeesPage() {
  const { can, me } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { departments, branches } = useOrgLookups();
  const [searchInput, setSearchInput] = useState(params.get('search') ?? '');

  const query = {
    search: params.get('search') ?? undefined,
    departmentId: params.get('departmentId') ?? undefined,
    branchId: params.get('branchId') ?? undefined,
    status: params.get('status') ?? undefined,
    employmentType: params.get('employmentType') ?? undefined,
    sort: params.get('sort') ?? 'name',
    order: params.get('order') ?? 'asc',
    page: Number(params.get('page') ?? 1),
    pageSize: 25,
  };

  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in patch)) next.delete('page');
    setParams(next, { replace: true });
  };

  // Debounce free-text search into the URL.
  useEffect(() => {
    const t = setTimeout(() => { if ((params.get('search') ?? '') !== searchInput.trim()) update({ search: searchInput.trim() || null }); }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  const { data, isPending, isFetching, error } = useQuery({
    queryKey: ['employees', query],
    queryFn: ({ signal }) => api<Paginated<EmployeeSummary>>(`/api/employees${qs(query)}`, { signal }),
    placeholderData: keepPreviousData,
  });

  const sortBy = (field: string) => update({ sort: field, order: query.sort === field && query.order === 'asc' ? 'desc' : 'asc' });
  const sortState = (field: string) => (query.sort === field ? (query.order as 'asc' | 'desc') : null);
  const hasFilters = FILTER_KEYS.some((k) => params.get(k));
  const scopeNote = me?.employeeScope === 'department' ? 'Showing your department' : me?.employeeScope === 'team' ? 'Showing you and your reports' : me?.employeeScope === 'self' ? 'Showing your own record' : undefined;

  return (
    <>
      <PageHeader
        title="Employees"
        description={scopeNote ?? 'Employee directory and records'}
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Employees' }]}
        actions={can('employee.create') && (
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate('/employees/new')}>Add employee</Button>
        )}
      />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <div className="relative w-full min-w-[220px] flex-1 sm:w-auto">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input type="search" aria-label="Search by name, employee ID or email" placeholder="Search name, ID or email" className="pl-9"
              value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
          </div>
          {can('org.read') && (
            <>
              <Select aria-label="Filter by department" className="w-[calc(50%-4px)] sm:w-auto sm:min-w-40" value={query.departmentId ?? ''} onChange={(e) => update({ departmentId: e.target.value || null })}>
                <option value="">All departments</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
              <Select aria-label="Filter by location" className="w-[calc(50%-4px)] sm:w-auto sm:min-w-36" value={query.branchId ?? ''} onChange={(e) => update({ branchId: e.target.value || null })}>
                <option value="">All locations</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </>
          )}
          <Select aria-label="Filter by status" className="w-[calc(50%-4px)] sm:w-auto sm:min-w-36" value={query.status ?? ''} onChange={(e) => update({ status: e.target.value || null })}>
            <option value="">All statuses</option>
            {EMPLOYEE_STATUSES.map((s) => <option key={s} value={s}>{EMPLOYEE_STATUS_LABELS[s]}</option>)}
          </Select>
          <Select aria-label="Filter by employment type" className="w-[calc(50%-4px)] sm:w-auto sm:min-w-36" value={query.employmentType ?? ''} onChange={(e) => update({ employmentType: e.target.value || null })}>
            <option value="">All types</option>
            {EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{EMPLOYMENT_TYPE_LABELS[t]}</option>)}
          </Select>
          {hasFilters && (
            <Button variant="ghost" size="sm" icon={<FilterX className="size-4" />} onClick={() => { setSearchInput(''); setParams({}, { replace: true }); }}>Clear</Button>
          )}
        </div>

        {error ? <div className="p-4"><Alert title="Could not load employees">{(error as Error).message}</Alert></div> : (
          <div className={isFetching && !isPending ? 'opacity-70 transition-opacity' : undefined}>
            <Table caption="Employees">
              <thead>
                <tr>
                  <Th sort={sortState('name')} onSort={() => sortBy('name')}>Employee</Th>
                  <Th sort={sortState('employeeCode')} onSort={() => sortBy('employeeCode')} className="hidden sm:table-cell">ID</Th>
                  <Th className="hidden md:table-cell">Department</Th>
                  <Th className="hidden lg:table-cell">Location</Th>
                  <Th className="hidden lg:table-cell">Type</Th>
                  <Th sort={sortState('dateOfJoining')} onSort={() => sortBy('dateOfJoining')} className="hidden sm:table-cell">Joined</Th>
                  <Th sort={sortState('status')} onSort={() => sortBy('status')}>Status</Th>
                </tr>
              </thead>
              <tbody>
                {isPending ? <SkeletonRows cols={7} /> : data?.items.map((e) => (
                  <tr key={e.id} className="hover:bg-surface-2">
                    <Td>
                      <Link to={`/employees/${e.id}`} className="group flex items-center gap-3">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-soft text-[11px] font-semibold text-primary" aria-hidden>{initials(e.fullName)}</span>
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-ink group-hover:underline">{e.fullName}</span>
                          <span className="block truncate text-xs text-muted">{e.designationTitle ?? 'No designation'}</span>
                        </span>
                      </Link>
                    </Td>
                    <Td className="hidden tabular-nums text-muted sm:table-cell">{e.employeeCode}</Td>
                    <Td className="hidden md:table-cell">{e.departmentName ?? <span className="text-muted">—</span>}</Td>
                    <Td className="hidden lg:table-cell">{e.branchName ?? <span className="text-muted">—</span>}</Td>
                    <Td className="hidden lg:table-cell">{EMPLOYMENT_TYPE_LABELS[e.employmentType]}</Td>
                    <Td className="hidden tabular-nums sm:table-cell">{formatDate(e.dateOfJoining)}</Td>
                    <Td><StatusBadge status={e.status} /></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {data && data.total === 0 && (
              <EmptyState icon={Users} title={hasFilters ? 'No employees match these filters' : 'No employees yet'}
                description={hasFilters ? 'Try a different search or clear the filters.' : can('employee.create') ? 'Add your first employee to get started.' : undefined}
                action={!hasFilters && can('employee.create') ? <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate('/employees/new')}>Add employee</Button> : undefined} />
            )}
            {data && data.total > 0 && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={(p) => update({ page: String(p) })} />}
          </div>
        )}
      </Card>
    </>
  );
}
