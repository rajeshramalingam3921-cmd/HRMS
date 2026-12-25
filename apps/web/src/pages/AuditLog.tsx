import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';
import type { AuditLogEntry, Paginated } from '@peopleos/shared';
import { api, qs } from '../lib/api';
import { formatDateTime, humanize } from '../lib/format';
import { Card } from '../components/ui/Card';
import { Alert, Badge, EmptyState } from '../components/ui/Feedback';
import { Select } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { Pagination, SkeletonRows, Table, Td, Th } from '../components/ui/Table';

const ENTITY_TYPES = ['employee', 'department', 'branch', 'designation', 'user', 'company'];

export function AuditLogPage() {
  const [page, setPage] = useState(1);
  const [entityType, setEntityType] = useState('');
  const { data, isPending, error } = useQuery({
    queryKey: ['audit', page, entityType],
    queryFn: () => api<Paginated<AuditLogEntry>>(`/api/audit-logs${qs({ page, pageSize: 50, entityType })}`),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="Audit log" description="Append-only record of sign-ins and changes in this company. Personal values are never stored here."
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Audit log' }]} />
      <Card>
        <div className="flex items-center gap-2 border-b border-line p-3">
          <Select aria-label="Filter by record type" className="w-auto" value={entityType} onChange={(e) => { setEntityType(e.target.value); setPage(1); }}>
            <option value="">All record types</option>
            {ENTITY_TYPES.map((t) => <option key={t} value={t}>{humanize(t)}</option>)}
          </Select>
        </div>
        {error ? <div className="p-4"><Alert>{(error as Error).message}</Alert></div> : (
          <>
            <Table caption="Audit events">
              <thead><tr><Th>When</Th><Th>Action</Th><Th>Actor</Th><Th className="hidden md:table-cell">Fields changed</Th><Th className="hidden lg:table-cell">IP</Th></tr></thead>
              <tbody>
                {isPending ? <SkeletonRows cols={5} /> : data?.items.map((a) => (
                  <tr key={a.id}>
                    <Td className="whitespace-nowrap tabular-nums text-muted">{formatDateTime(a.createdAt)}</Td>
                    <Td>
                      <Badge tone={a.action.includes('failed') || a.action.includes('locked') ? 'danger' : a.action.includes('sensitive') ? 'warning' : 'neutral'}>{humanize(a.action)}</Badge>
                      {a.entityType === 'employee' && a.entityId && <Link to={`/employees/${a.entityId}`} className="ml-2 text-xs text-muted hover:underline">View record</Link>}
                    </Td>
                    <Td>{a.actorName ?? <span className="text-muted">System</span>}</Td>
                    <Td className="hidden max-w-md text-muted md:table-cell"><span className="line-clamp-2">{a.changedFields.join(', ') || '—'}</span></Td>
                    <Td className="hidden tabular-nums text-muted lg:table-cell">{a.ip ?? '—'}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {data?.total === 0 && <EmptyState icon={ScrollText} title="No audit events" />}
            {data && data.total > 0 && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
          </>
        )}
      </Card>
    </>
  );
}
