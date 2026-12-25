import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Mail, Pencil, ShieldCheck, UserPlus, Users } from 'lucide-react';
import { ASSIGNABLE_ROLES, ROLE_LABELS, type CompanyUser, type EmailOverview, type EmailStatus, type OneTimeLink, type Role } from '@peopleos/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime } from '../lib/format';
import { CopyField } from '../components/CopyField';
import { EmployeePicker } from '../components/EmployeePicker';
import { Button, IconButton } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState } from '../components/ui/Feedback';
import { Field, Input, Select } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';

function LinkDialog({ link, title, onClose }: { link: OneTimeLink; title: string; onClose: () => void }) {
  if (link.delivery === 'EMAIL') {
    return (
      <Dialog open onClose={onClose} title={title.replace(' link', ' sent')} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
        <Alert tone="success">
          A one-time link is being emailed to <strong>{link.email}</strong>. It expires {formatDateTime(link.expiresAt)}. The link is not shown here;
          delivery progress is listed under Account emails on this page.
        </Alert>
      </Dialog>
    );
  }
  return (
    <Dialog open onClose={onClose} title={title} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="space-y-3">
        <Alert tone="info">
          {link.notEmailedReason ? `Not emailed (${link.notEmailedReason}). ` : 'Email delivery is not turned on. '}
          Share this one-time link with the person through a trusted channel. It is shown only once and expires {formatDateTime(link.expiresAt)}.
        </Alert>
        <CopyField value={link.url} label="One-time link" />
      </div>
    </Dialog>
  );
}

const EMAIL_STATUS: Record<EmailStatus, { label: string; tone: 'success' | 'danger' | 'neutral' | 'warning' | 'info' }> = {
  QUEUED: { label: 'Queued', tone: 'info' }, SENDING: { label: 'Sending', tone: 'info' }, SENT: { label: 'Sent', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' }, SKIPPED: { label: 'Not emailed', tone: 'neutral' },
};

/** Delivery log of invitation and reset emails. Shows status only: never the message or its link. */
function EmailLog() {
  const { data } = useQuery({ queryKey: ['users', 'email-log'], queryFn: () => api<EmailOverview>('/api/users/email-log'), refetchInterval: 15_000 });
  if (!data || (!data.enabled && data.items.length === 0)) return null;
  return (
    <Card className="mt-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-5 py-4">
        <div>
          <h2 className="text-base font-semibold">Account emails</h2>
          <p className="text-sm text-muted">Invitations and password resets sent by PeopleOS. Failed messages are retried up to 5 times.</p>
        </div>
        {!data.enabled && <Badge tone="neutral">Email delivery off</Badge>}
      </div>
      {data.items.length === 0 ? <EmptyState icon={Mail} title="No account emails yet" /> : (
        <Table caption="Account emails">
          <thead><tr><Th>Recipient</Th><Th>Email</Th><Th>Status</Th><Th className="hidden md:table-cell">Queued</Th><Th className="hidden lg:table-cell">Details</Th></tr></thead>
          <tbody>
            {data.items.map((i) => (
              <tr key={i.id}>
                <Td className="break-all">{i.toAddress}</Td>
                <Td>{i.kind === 'INVITE' ? 'Invitation' : 'Password reset'}</Td>
                <Td><Badge tone={EMAIL_STATUS[i.status].tone}>{EMAIL_STATUS[i.status].label}</Badge></Td>
                <Td className="hidden text-muted md:table-cell">{formatDateTime(i.sentAt ?? i.createdAt)}</Td>
                <Td className="hidden text-xs text-muted lg:table-cell">{i.lastError ?? (i.attempts > 1 ? `${i.attempts} attempts` : '')}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function UserDialog({ user, onClose, onLink }: { user: CompanyUser | null; onClose: () => void; onLink: (l: OneTimeLink, t: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({ email: '', fullName: '', role: (user?.role ?? 'EMPLOYEE') as Role, status: user?.membershipStatus ?? 'ACTIVE' });
  const [emp, setEmp] = useState(user?.employee ? { id: user.employee.id, label: `${user.employee.fullName} (${user.employee.employeeCode})` } : null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => user
      ? api(`/api/users/${user.userId}`, { method: 'PATCH', body: { role: v.role, membershipStatus: v.status, employeeId: emp?.id ?? null } })
      : api<{ invite: OneTimeLink | null }>('/api/users', { method: 'POST', body: { email: v.email, fullName: v.fullName, role: v.role, employeeId: emp?.id ?? null } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['users'] });
      toast('success', user ? 'User updated' : 'User added');
      onClose();
      const invite = (r as { invite?: OneTimeLink | null }).invite;
      if (invite) onLink(invite, 'Invitation link');
    },
    onError: (e) => { if (e instanceof ApiError) { setErrors(e.fields ?? {}); setError(e.message); } else setError('Could not save.'); },
  });
  return (
    <Dialog open onClose={onClose} title={user ? `Edit ${user.fullName}` : 'Add user'} footer={
      <><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="user-form" loading={save.isPending}>{user ? 'Save' : 'Add user'}</Button></>
    }>
      <form id="user-form" noValidate className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); setError(null); save.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        {!user && <>
          <Field label="Full name" required error={errors.fullName}>{(p) => <Input {...p} value={v.fullName} onChange={(e) => setV({ ...v, fullName: e.target.value })} autoFocus />}</Field>
          <Field label="Work email" required error={errors.email}>{(p) => <Input {...p} type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />}</Field>
        </>}
        <Field label="Role" required error={errors.role}>{(p) => (
          <Select {...p} value={v.role} onChange={(e) => setV({ ...v, role: e.target.value as Role })}>
            {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </Select>)}
        </Field>
        <Field label="Linked employee record" error={errors.employeeId} hint="Links this sign-in to an employee for self-service and team scope">
          {(p) => <EmployeePicker id={p.id} value={emp} onChange={setEmp} />}
        </Field>
        {user && (
          <Field label="Access">{(p) => (
            <Select {...p} value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as 'ACTIVE' | 'SUSPENDED' })}>
              <option value="ACTIVE">Active</option>
              <option value="SUSPENDED">Suspended (signs out and blocks access to this company)</option>
            </Select>)}
          </Field>
        )}
      </form>
    </Dialog>
  );
}

export function UsersPage() {
  const { me } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<CompanyUser | null | 'new'>(null);
  const [link, setLink] = useState<{ link: OneTimeLink; title: string } | null>(null);
  const { data, isPending, error } = useQuery({ queryKey: ['users'], queryFn: () => api<CompanyUser[]>('/api/users') });
  const reset = useMutation({
    mutationFn: (u: CompanyUser) => api<OneTimeLink>(`/api/users/${u.userId}/reset-link`, { method: 'POST', body: {} }),
    onSuccess: (l) => { setLink({ link: l, title: 'Password reset link' }); void qc.invalidateQueries({ queryKey: ['users', 'email-log'] }); },
    onError: (e) => toast('error', (e as Error).message),
  });
  return (
    <>
      <PageHeader title="Users & roles" description="Who can sign in to this company and what they can do"
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Users & roles' }]}
        actions={<Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setEditing('new')}>Add user</Button>} />
      <Card>
        {error ? <div className="p-4"><Alert>{(error as Error).message}</Alert></div> : (
          <Table caption="Users">
            <thead><tr><Th>User</Th><Th>Role</Th><Th className="hidden md:table-cell">Employee</Th><Th className="hidden lg:table-cell">Last sign-in</Th><Th>Status</Th><Th className="w-24"><span className="sr-only">Actions</span></Th></tr></thead>
            <tbody>
              {isPending ? <SkeletonRows cols={6} /> : data?.map((u) => (
                <tr key={u.userId} className="hover:bg-surface-2">
                  <Td><p className="font-medium">{u.fullName} {u.mfaEnabled && <ShieldCheck className="inline size-3.5 text-success" aria-label="Two-factor on" />}</p><p className="text-xs text-muted">{u.email}</p></Td>
                  <Td>{ROLE_LABELS[u.role]}</Td>
                  <Td className="hidden md:table-cell">{u.employee ? `${u.employee.fullName} · ${u.employee.employeeCode}` : <span className="text-muted">Not linked</span>}</Td>
                  <Td className="hidden text-muted lg:table-cell">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : 'Never'}</Td>
                  <Td>{u.membershipStatus === 'ACTIVE' ? <Badge tone="success">Active</Badge> : <Badge tone="danger">Suspended</Badge>}</Td>
                  <Td>
                    {u.userId !== me?.user.id && (
                      <div className="flex">
                        <IconButton label={`Edit ${u.fullName}`} onClick={() => setEditing(u)}><Pencil className="size-4" /></IconButton>
                        <IconButton label={`Password reset for ${u.fullName}`} onClick={() => reset.mutate(u)}><KeyRound className="size-4" /></IconButton>
                      </div>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {data?.length === 0 && <EmptyState icon={Users} title="No users yet" />}
      </Card>
      <EmailLog />
      {editing && <UserDialog user={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onLink={(l, t) => setLink({ link: l, title: t })} />}
      {link && <LinkDialog link={link.link} title={link.title} onClose={() => setLink(null)} />}
    </>
  );
}
