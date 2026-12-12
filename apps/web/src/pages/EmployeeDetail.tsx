import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Clock, Download, Lock, Pencil, UserX } from 'lucide-react';
import { EMPLOYMENT_TYPE_LABELS, type EmployeeDetail, type TimelineEvent } from '@peopleos/shared';
import { api, ApiError, downloadFile } from '../lib/api';
import { errText } from '../lib/forms';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../lib/auth';
import { CompensationPanel } from '../components/CompensationPanel';
import { formatDate, formatDateTime, humanize, initials } from '../lib/format';
import { StatusBadge } from '../components/StatusBadge';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { Alert, EmptyState, Skeleton } from '../components/ui/Feedback';
import { PageHeader } from '../components/ui/PageHeader';
import { DocumentsPanel } from './Documents';

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm text-ink">{children ?? <span className="text-muted">—</span>}</dd>
    </div>
  );
}

const TABS = ['overview', 'personal', 'documents', 'timeline', 'compensation'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABELS: Record<Tab, string> = { overview: 'Overview', personal: 'Personal details', documents: 'Documents', timeline: 'Timeline', compensation: 'Compensation' };

export function EmployeeDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('overview');
  const { can, me } = useAuth();
  const toast = useToast();
  const tabs = TABS.filter((t) => (t !== 'compensation' || can('compensation.read') || me?.employeeId === id)
    && (t !== 'documents' || can('employee.sensitive.read') || me?.employeeId === id));
  const { data: e, isPending, error } = useQuery({ queryKey: ['employee', id], queryFn: () => api<EmployeeDetail>(`/api/employees/${id}`) });
  const timeline = useQuery({
    queryKey: ['employee', id, 'timeline'],
    queryFn: () => api<TimelineEvent[]>(`/api/employees/${id}/timeline`),
    enabled: tab === 'timeline' && !!e,
  });

  if (error) {
    const nf = error instanceof ApiError && error.status === 404;
    return (
      <Card><EmptyState icon={UserX} title={nf ? 'Employee not found' : 'Could not load employee'}
        description={nf ? 'The record does not exist or you do not have access to it.' : (error as Error).message}
        action={<Button onClick={() => navigate('/employees')}>Back to employees</Button>} /></Card>
    );
  }
  if (isPending || !e) {
    return <div className="space-y-4"><Skeleton className="h-6 w-48" /><Card className="p-6"><Skeleton className="h-16 w-full" /></Card><Card className="h-64 p-6"><Skeleton className="h-full" /></Card></div>;
  }

  return (
    <>
      <PageHeader
        title={e.fullName}
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Employees', to: '/employees' }, { label: e.fullName }]}
        actions={<>
          {can('privacy.manage') && can('employee.sensitive.read') && me?.employeeId !== e.id && (
            <Button icon={<Download className="size-4" />} title="For a personal-data request from this employee. The download is audited."
              onClick={() => downloadFile(`/api/employees/${e.id}/personal-data`, 'personal-data.json')
                .then(() => toast('success', 'Personal data downloaded. The download has been recorded in the audit log.'))
                .catch((x) => toast('error', errText(x)))}>Personal data</Button>
          )}
          {e.canEdit && <Button variant="primary" icon={<Pencil className="size-4" />} onClick={() => navigate(`/employees/${e.id}/edit`)}>Edit</Button>}
        </>}
      />
      <Card className="mb-4">
        <div className="flex flex-wrap items-center gap-4 p-5">
          <div className="brand-tile flex size-14 items-center justify-center rounded-full text-lg font-semibold text-white" aria-hidden>{initials(e.fullName)}</div>
          <div className="min-w-48 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-lg font-semibold">{e.fullName}</p>
              <StatusBadge status={e.status} />
            </div>
            <p className="text-sm text-muted">{[e.designation?.title, e.department?.name, e.branch?.name].filter(Boolean).join(' · ') || 'No role assigned'}</p>
          </div>
          <dl className="grid grid-cols-2 gap-x-8 gap-y-2 sm:grid-cols-3">
            <Detail label="Employee ID"><span className="tabular-nums">{e.employeeCode}</span></Detail>
            <Detail label="Joined">{formatDate(e.dateOfJoining)}</Detail>
            <Detail label="Type">{EMPLOYMENT_TYPE_LABELS[e.employmentType]}</Detail>
          </dl>
        </div>
        <div role="tablist" aria-label="Employee sections" className="flex gap-1 overflow-x-auto border-t border-line px-3">
          {tabs.map((t) => (
            <button key={t} role="tab" type="button" id={`tab-${t}`} aria-selected={tab === t} aria-controls={`panel-${t}`}
              onClick={() => setTab(t)}
              onKeyDown={(ev) => {
                const i = tabs.indexOf(t);
                if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
                  const n = tabs[(i + (ev.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]!;
                  setTab(n); document.getElementById(`tab-${n}`)?.focus();
                }
              }}
              tabIndex={tab === t ? 0 : -1}
              className={`-mb-px shrink-0 border-b-2 px-3 py-2.5 text-sm font-medium ${tab === t ? 'border-primary text-ink' : 'border-transparent text-muted hover:text-ink'}`}>
              {TAB_LABELS[t]}
            </button>
          ))}
        </div>
      </Card>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'overview' && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title="Employment" />
              <dl className="grid grid-cols-2 gap-4 p-4">
                <Detail label="Department">{e.department?.name}</Detail>
                <Detail label="Designation">{e.designation?.title}</Detail>
                <Detail label="Location">{e.branch?.name}</Detail>
                <Detail label="Reporting manager">
                  {e.manager ? <Link to={`/employees/${e.manager.id}`} className="text-ink underline-offset-2 hover:underline">{e.manager.fullName}</Link> : null}
                </Detail>
                <Detail label="Employment type">{EMPLOYMENT_TYPE_LABELS[e.employmentType]}</Detail>
                <Detail label="Date of joining">{formatDate(e.dateOfJoining)}</Detail>
                <Detail label="Probation ends">{e.probationEndDate ? formatDate(e.probationEndDate) : null}</Detail>
                <Detail label="Confirmation date">{e.confirmationDate ? formatDate(e.confirmationDate) : null}</Detail>
                {(e.exitDate || e.status === 'EXITED' || e.status === 'NOTICE_PERIOD') && <>
                  <Detail label="Exit date">{e.exitDate ? formatDate(e.exitDate) : null}</Detail>
                  <Detail label="Exit reason">{e.exitReason}</Detail>
                </>}
              </dl>
            </Card>
            <Card>
              <CardHeader title="Work contact" />
              <dl className="grid grid-cols-2 gap-4 p-4">
                <Detail label="Work email">{e.workEmail ? <a href={`mailto:${e.workEmail}`} className="break-all hover:underline">{e.workEmail}</a> : null}</Detail>
                <Detail label="Work phone">{e.workPhone}</Detail>
                <Detail label="Record created">{formatDateTime(e.createdAt)}</Detail>
                <Detail label="Last updated">{formatDateTime(e.updatedAt)}</Detail>
              </dl>
            </Card>
          </div>
        )}

        {tab === 'personal' && (e.sensitive ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title="Personal information" description="Restricted. Access to this section is logged." />
              <dl className="grid grid-cols-2 gap-4 p-4">
                <Detail label="Personal email">{e.sensitive.personalEmail}</Detail>
                <Detail label="Personal phone">{e.sensitive.personalPhone}</Detail>
                <Detail label="Date of birth">{e.sensitive.dateOfBirth ? formatDate(e.sensitive.dateOfBirth) : null}</Detail>
                <Detail label="Gender">{e.sensitive.gender ? humanize(e.sensitive.gender.toLowerCase()) : null}</Detail>
                <Detail label="Address">{[e.sensitive.addressLine, e.sensitive.city, e.sensitive.state, e.sensitive.postalCode].filter(Boolean).join(', ') || null}</Detail>
              </dl>
            </Card>
            <Card>
              <CardHeader title="Emergency contacts" />
              {e.sensitive.emergencyContacts.length === 0 ? <p className="p-4 text-sm text-muted">No emergency contacts recorded.</p> : (
                <ul className="divide-y divide-line">
                  {e.sensitive.emergencyContacts.map((c, i) => (
                    <li key={i} className="flex justify-between gap-3 px-4 py-3 text-sm">
                      <span><span className="font-medium">{c.name}</span> <span className="text-muted">· {c.relationship}</span></span>
                      <span className="tabular-nums">{c.phone}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        ) : (
          <Card><EmptyState icon={Lock} title="Restricted information" description="Your role does not include access to this employee's personal details." /></Card>
        ))}

        {tab === 'documents' && <DocumentsPanel employeeId={e.id} />}
        {tab === 'compensation' && <CompensationPanel employeeId={e.id} employeeName={e.fullName} />}

        {tab === 'timeline' && (
          <Card>
            <CardHeader title="Lifecycle timeline" description="Organisational changes recorded for this employee" />
            {timeline.isPending ? <div className="p-4"><Skeleton className="h-20" /></div>
              : timeline.error ? <div className="p-4"><Alert>{(timeline.error as Error).message}</Alert></div>
              : timeline.data && timeline.data.length === 0 ? <EmptyState icon={Clock} title="No events yet" />
              : (
                <ol className="relative space-y-5 p-5">
                  {timeline.data?.map((ev) => (
                    <li key={ev.id} className="relative pl-6">
                      <span className="absolute left-0 top-1.5 size-2.5 rounded-full border-2 border-surface bg-primary ring-1 ring-line-strong" aria-hidden />
                      <p className="text-sm font-medium text-ink">{ev.summary}</p>
                      <p className="text-xs text-muted">Effective {formatDate(ev.effectiveDate)}{ev.actorName ? ` · recorded by ${ev.actorName}` : ''}</p>
                    </li>
                  ))}
                </ol>
              )}
          </Card>
        )}
      </div>
    </>
  );
}
