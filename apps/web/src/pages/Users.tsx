import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Pencil, ShieldCheck, UserPlus, Users } from 'lucide-react';
import { ASSIGNABLE_ROLES, ROLE_LABELS, type CompanyUser, type OneTimeLink, type Role } from '@peopleos/shared';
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
  return (
    <Dialog open onClose={onClose} title={title} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="space-y-3">
        <Alert tone="info">PeopleOS does not send email yet. Share this one-time link with the person through a trusted channel. It is shown only once and expires {formatDateTime(link.expiresAt)}.</Alert>
        <CopyField value={link.url} label="One-time link" />
      </div>
    </Dialog>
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
  const [editing, setEditing] = useState<CompanyUser | null | 'new'>(null);
  const [link, setLink] = useState<{ link: OneTimeLink; title: string } | null>(null);
  const { data, isPending, error } = useQuery({ queryKey: ['users'], queryFn: () => api<CompanyUser[]>('/api/users') });
  const reset = useMutation({
    mutationFn: (u: CompanyUser) => api<OneTimeLink>(`/api/users/${u.userId}/reset-link`, { method: 'POST', body: {} }),
    onSuccess: (l) => setLink({ link: l, title: 'Password reset link' }),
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
                        <IconButton label={`Create password reset link for ${u.fullName}`} onClick={() => reset.mutate(u)}><KeyRound className="size-4" /></IconButton>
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
      {editing && <UserDialog user={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onLink={(l, t) => setLink({ link: l, title: t })} />}
      {link && <LinkDialog link={link.link} title={link.title} onClose={() => setLink(null)} />}
    </>
  );
}
