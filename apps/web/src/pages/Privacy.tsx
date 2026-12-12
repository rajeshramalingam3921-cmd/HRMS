import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert, UserX } from 'lucide-react';
import type { AnonymisationBlocker, AnonymisationCandidate, AnonymisationRequestItem, PrivacyOverview } from '@peopleos/shared';
import { api } from '../lib/api';
import { errText, useSubmit } from '../lib/forms';
import { formatDate, formatDateTime } from '../lib/format';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { ConfirmDialog, Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState, Skeleton } from '../components/ui/Feedback';
import { Field, Input, Select } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { Table, Td, Th } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';

const KEY = ['privacy'];
const BLOCKER_LABELS: Record<AnonymisationBlocker, string> = {
  OPEN_SETTLEMENT: 'Final settlement not paid',
  OPEN_PAYROLL: 'In an unlocked payroll run',
  OPEN_REQUEST: 'Request awaiting approval',
};
const STATUS_TONE = { REQUESTED: 'warning', COMPLETED: 'success', REJECTED: 'neutral', CANCELLED: 'neutral' } as const;
const STATUS_LABEL = { REQUESTED: 'Awaiting approval', COMPLETED: 'Anonymised', REJECTED: 'Rejected', CANCELLED: 'Cancelled' } as const;

function RetentionCard({ years }: { years: number | null }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [v, setV] = useState(years === null ? '' : String(years));
  const m = useSubmit(() => api('/api/privacy/settings', { method: 'PUT', body: { retentionYears: v === '' ? null : Number(v) } }), () => {
    toast('success', v === '' ? 'Anonymisation turned off.' : `Retention set to ${v} years after exit.`);
    void qc.invalidateQueries({ queryKey: KEY });
  });
  return (
    <Card>
      <CardHeader title="Retention period" description="How long personal data of former employees is kept after their exit date. Set it from your legal and statutory obligations (for example payroll, tax and labour records); PeopleOS does not assume one." />
      <form className="flex flex-wrap items-end gap-3 p-5" noValidate onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <Field label="Years after exit" error={m.errors.retentionYears} hint="Leave empty to keep anonymisation off" className="w-60">{(p) => (
          <Select {...p} value={v} onChange={(e) => setV(e.target.value)}>
            <option value="">Not set (off)</option>
            {Array.from({ length: 50 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n} {n === 1 ? 'year' : 'years'}</option>)}
          </Select>)}
        </Field>
        <Button type="submit" variant="primary" loading={m.isPending} disabled={v === (years === null ? '' : String(years))}>Save</Button>
        {m.error && <div className="w-full"><Alert>{m.error}</Alert></div>}
      </form>
    </Card>
  );
}

function RequestDialog({ c, onClose }: { c: AnonymisationCandidate; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const m = useSubmit(() => api('/api/privacy/anonymisations', { method: 'POST', body: { employeeId: c.employeeId, reason } }), () => {
    toast('success', 'Request sent. Another HR or company administrator must approve it.');
    void qc.invalidateQueries({ queryKey: KEY });
    onClose();
  });
  return (
    <Dialog open onClose={onClose} title={`Request anonymisation of ${c.name}`} description={`${c.employeeCode} · exited ${formatDate(c.exitDate)}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="anon-request" loading={m.isPending}>Send for approval</Button></>}>
      <form id="anon-request" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        <Alert tone="info">Once approved by a second person, their name, contact details, address, bank details, notes and uploaded files are permanently removed. Employment dates, pay and tax amounts stay under the employee code. This cannot be undone.</Alert>
        <Field label="Reason" required error={m.errors.reason} hint="For example: retention period ended, no open claims or legal hold">{(p) => (
          <Input {...p} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />)}
        </Field>
      </form>
    </Dialog>
  );
}

function ApproveDialog({ r, onClose }: { r: AnonymisationRequestItem; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const m = useSubmit(() => api<{ filesNotDeleted: number }>(`/api/privacy/anonymisations/${r.id}/decision`, { method: 'POST', body: { decision: 'APPROVE', confirmEmployeeCode: code } }), (res) => {
    toast(res.filesNotDeleted ? 'error' : 'success', res.filesNotDeleted
      ? `Anonymised, but ${res.filesNotDeleted} stored file(s) could not be deleted. Ask your administrator to check the server log.`
      : `${r.employee.code} has been anonymised.`);
    void qc.invalidateQueries({ queryKey: KEY });
    onClose();
  });
  return (
    <Dialog open onClose={onClose} title="Approve anonymisation" description={`${r.employee.name} · ${r.employee.code}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="danger" type="submit" form="anon-approve" loading={m.isPending} disabled={!code}>Anonymise permanently</Button></>}>
      <form id="anon-approve" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        <p className="text-sm">Requested by {r.requestedBy ?? 'a former user'} on {formatDateTime(r.requestedAt)}: “{r.reason}”</p>
        <Alert>This permanently removes this person’s personal data and uploaded files and closes their login. It cannot be undone.</Alert>
        <Field label={`Type the employee code (${r.employee.code}) to confirm`} required error={m.errors.confirmEmployeeCode}>{(p) => (
          <Input {...p} value={code} autoComplete="off" onChange={(e) => setCode(e.target.value)} />)}
        </Field>
      </form>
    </Dialog>
  );
}

function RejectDialog({ r, onClose }: { r: AnonymisationRequestItem; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const m = useSubmit(() => api(`/api/privacy/anonymisations/${r.id}/decision`, { method: 'POST', body: { decision: 'REJECT', note } }), () => {
    toast('success', 'Request rejected.');
    void qc.invalidateQueries({ queryKey: KEY });
    onClose();
  });
  return (
    <Dialog open onClose={onClose} title="Reject request" description={`${r.employee.name} · ${r.employee.code}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="anon-reject" loading={m.isPending}>Reject</Button></>}>
      <form id="anon-reject" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        <Field label="Reason" required error={m.errors.note} hint="For example: legal hold, open claim">{(p) => <Input {...p} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />}</Field>
      </form>
    </Dialog>
  );
}

export function PrivacyPage() {
  const toast = useToast();
  const qc = useQueryClient();
  const { data, isPending, error } = useQuery({ queryKey: KEY, queryFn: () => api<PrivacyOverview>('/api/privacy') });
  const [requesting, setRequesting] = useState<AnonymisationCandidate | null>(null);
  const [approving, setApproving] = useState<AnonymisationRequestItem | null>(null);
  const [rejecting, setRejecting] = useState<AnonymisationRequestItem | null>(null);
  const [cancelling, setCancelling] = useState<AnonymisationRequestItem | null>(null);
  const [busy, setBusy] = useState(false);

  const cancel = async () => {
    if (!cancelling) return;
    setBusy(true);
    try {
      await api(`/api/privacy/anonymisations/${cancelling.id}/cancel`, { method: 'POST', body: {} });
      toast('success', 'Request cancelled.');
      void qc.invalidateQueries({ queryKey: KEY });
      setCancelling(null);
    } catch (e) { toast('error', errText(e)); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Privacy" description="Retention and anonymisation of former employees’ personal data. Employees download their own data from their Account page." crumbs={[{ label: 'Home', to: '/' }, { label: 'Privacy' }]} />
      {error && <Alert>{errText(error)}</Alert>}
      {isPending ? <Skeleton className="h-80" /> : data && (
        <div className="space-y-5">
          <RetentionCard key={String(data.retentionYears)} years={data.retentionYears} />
          <Card>
            <CardHeader title="Due for anonymisation" description={data.retentionYears === null
              ? 'Set a retention period to see former employees whose data is due for removal.'
              : `Former employees whose exit date is more than ${data.retentionYears} year(s) before ${formatDate(data.today)}.`} />
            {data.retentionYears === null ? null : data.candidates.length === 0
              ? <EmptyState icon={UserX} title="Nobody is due" description="No former employee has passed the retention period." />
              : (
                <Table caption="Former employees due for anonymisation">
                  <thead><tr><Th>Employee</Th><Th>Exited</Th><Th>Due since</Th><Th>Status</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
                  <tbody>
                    {data.candidates.map((c) => (
                      <tr key={c.employeeId}>
                        <Td><p className="font-medium">{c.name}</p><p className="text-xs text-muted">{c.employeeCode}</p></Td>
                        <Td>{formatDate(c.exitDate)}</Td>
                        <Td>{formatDate(c.eligibleSince)}</Td>
                        <Td>{c.blockers.length ? <div className="flex flex-wrap gap-1">{c.blockers.map((b) => <Badge key={b} tone="warning">{BLOCKER_LABELS[b]}</Badge>)}</div> : <Badge tone="info">Ready</Badge>}</Td>
                        <Td className="text-right">
                          <Button size="sm" disabled={c.blockers.length > 0} onClick={() => setRequesting(c)}>Request anonymisation</Button>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
          </Card>
          <Card>
            <CardHeader title="Requests" description="Each request needs a second person to approve it. The approver retypes the employee code." />
            {data.requests.length === 0 ? <EmptyState icon={ShieldAlert} title="No requests yet" description="Requests appear here once someone asks to anonymise a former employee." /> : (
              <Table caption="Anonymisation requests">
                <thead><tr><Th>Employee</Th><Th>Requested</Th><Th>Status</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
                <tbody>
                  {data.requests.map((r) => (
                    <tr key={r.id}>
                      <Td><p className="font-medium">{r.employee.name}</p><p className="text-xs text-muted">{r.employee.code}</p></Td>
                      <Td><p>{formatDateTime(r.requestedAt)}</p><p className="text-xs text-muted">{r.requestedBy ?? 'A former user'}: {r.reason}</p></Td>
                      <Td>
                        <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
                        {r.decidedAt && r.status !== 'CANCELLED' && <p className="mt-1 text-xs text-muted">{r.decidedBy} · {formatDateTime(r.decidedAt)}{r.decisionNote ? ` · ${r.decisionNote}` : ''}</p>}
                      </Td>
                      <Td className="text-right">
                        <div className="flex flex-wrap justify-end gap-2">
                          {r.canDecide && <><Button size="sm" onClick={() => setRejecting(r)}>Reject</Button><Button size="sm" variant="danger" onClick={() => setApproving(r)}>Approve…</Button></>}
                          {r.canCancel && <Button size="sm" onClick={() => setCancelling(r)}>Cancel request</Button>}
                          {r.status === 'REQUESTED' && !r.canDecide && !r.canCancel && <span className="text-xs text-muted">Waiting for another approver</span>}
                        </div>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </div>
      )}
      {requesting && <RequestDialog c={requesting} onClose={() => setRequesting(null)} />}
      {approving && <ApproveDialog r={approving} onClose={() => setApproving(null)} />}
      {rejecting && <RejectDialog r={rejecting} onClose={() => setRejecting(null)} />}
      <ConfirmDialog open={!!cancelling} onCancel={() => setCancelling(null)} onConfirm={() => void cancel()} loading={busy}
        title="Cancel this request?" message="Nothing has been changed yet. You can request it again later." confirmLabel="Cancel request" />
    </>
  );
}
