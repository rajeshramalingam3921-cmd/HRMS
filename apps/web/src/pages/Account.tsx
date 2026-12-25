import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { Download, Monitor, ShieldCheck, ShieldOff } from 'lucide-react';
import { ROLE_LABELS, type MfaSetupResponse, type SessionInfo } from '@peopleos/shared';
import { api, ApiError, downloadFile } from '../lib/api';
import { errText } from '../lib/forms';
import { useAuth } from '../lib/auth';
import { formatDateTime } from '../lib/format';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { ConfirmDialog, Dialog } from '../components/ui/Dialog';
import { Alert, Badge } from '../components/ui/Feedback';
import { Field, Input } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { useToast } from '../components/ui/Toast';

function describeAgent(ua: string | null) {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return [browser, os].filter(Boolean).join(' on ');
}

function MfaCard() {
  const { me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [setup, setSetup] = useState<MfaSetupResponse | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disableOpen, setDisableOpen] = useState(false);
  const [dis, setDis] = useState({ password: '', code: '' });
  useEffect(() => { if (setup) void QRCode.toDataURL(setup.otpauthUri, { margin: 1, width: 192 }).then(setQr); }, [setup]);
  const enabled = me?.user.mfaEnabled;

  const start = useMutation({ mutationFn: () => api<MfaSetupResponse>('/api/auth/mfa/setup', { method: 'POST', body: {} }), onSuccess: setSetup,
    onError: (e) => setError((e as Error).message) });
  const enable = useMutation({
    mutationFn: () => api<{ recoveryCodes: string[] }>('/api/auth/mfa/enable', { method: 'POST', body: { code } }),
    onSuccess: async (r) => { setCodes(r.recoveryCodes); setSetup(null); setCode(''); await qc.invalidateQueries({ queryKey: ['me'] }); },
    onError: (e) => setError((e as Error).message),
  });
  const disable = useMutation({
    mutationFn: () => api('/api/auth/mfa/disable', { method: 'POST', body: dis }),
    onSuccess: async () => { setDisableOpen(false); setDis({ password: '', code: '' }); toast('success', 'Two-factor authentication turned off'); await qc.invalidateQueries({ queryKey: ['me'] }); },
    onError: (e) => setError((e as Error).message),
  });

  return (
    <Card>
      <CardHeader title="Two-factor authentication" description="Use an authenticator app (such as Google Authenticator, Microsoft Authenticator or 1Password)."
        actions={enabled ? <Badge tone="success"><ShieldCheck className="size-3.5" />On</Badge> : <Badge><ShieldOff className="size-3.5" />Off</Badge>} />
      <div className="space-y-4 p-4">
        {error && <Alert>{error}</Alert>}
        {codes && (
          <Alert tone="success" title="Two-factor authentication is on. Save your recovery codes.">
            <p>Each code works once if you lose your device. They will not be shown again.</p>
            <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-sm">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
          </Alert>
        )}
        {!enabled && !setup && <Button variant="primary" onClick={() => { setError(null); start.mutate(); }} loading={start.isPending}>Set up two-factor authentication</Button>}
        {setup && (
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); setError(null); enable.mutate(); }} className="space-y-4">
            <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
              <li>Scan this QR code with your authenticator app, or enter the key manually.</li>
              <li>Enter the 6-digit code the app shows.</li>
            </ol>
            <div className="flex flex-wrap items-center gap-4">
              {qr ? <img src={qr} alt="QR code for your authenticator app" className="size-44 rounded-md border border-line bg-white p-1" /> : <div className="size-44 skeleton" />}
              <div className="min-w-0 text-sm">
                <p className="text-xs text-muted">Setup key</p>
                <p className="break-all font-mono">{setup.secret.match(/.{1,4}/g)?.join(' ')}</p>
              </div>
            </div>
            <Field label="Code from your app" required>{(p) => <Input {...p} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} className="max-w-40" />}</Field>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" loading={enable.isPending} disabled={code.length !== 6}>Verify and turn on</Button>
              <Button onClick={() => setSetup(null)}>Cancel</Button>
            </div>
          </form>
        )}
        {enabled && <Button onClick={() => { setError(null); setDisableOpen(true); }}>Turn off</Button>}
      </div>
      <Dialog open={disableOpen} onClose={() => setDisableOpen(false)} title="Turn off two-factor authentication" size="sm" footer={
        <><Button onClick={() => setDisableOpen(false)}>Cancel</Button><Button variant="danger" loading={disable.isPending} onClick={() => disable.mutate()} disabled={!dis.password || !dis.code}>Turn off</Button></>
      }>
        <div className="space-y-3">
          <p className="text-sm text-muted">Confirm with your password and a current code or recovery code.</p>
          <Field label="Password" required>{(p) => <Input {...p} type="password" autoComplete="current-password" value={dis.password} onChange={(e) => setDis({ ...dis, password: e.target.value })} />}</Field>
          <Field label="Code" required>{(p) => <Input {...p} autoComplete="one-time-code" value={dis.code} onChange={(e) => setDis({ ...dis, code: e.target.value })} />}</Field>
        </div>
      </Dialog>
    </Card>
  );
}

function SessionsCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const [revoke, setRevoke] = useState<SessionInfo | null>(null);
  const { data } = useQuery({ queryKey: ['sessions'], queryFn: () => api<SessionInfo[]>('/api/auth/sessions') });
  const m = useMutation({
    mutationFn: (id: string) => api(`/api/auth/sessions/${id}/revoke`, { method: 'POST', body: {} }),
    onSuccess: async () => { setRevoke(null); toast('success', 'Session signed out'); await qc.invalidateQueries({ queryKey: ['sessions'] }); },
  });
  return (
    <Card className="lg:col-span-2">
      <CardHeader title="Active sessions" description="Devices currently signed in to your account" />
      <ul className="divide-y divide-line">
        {data?.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <Monitor className="size-4 text-muted" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-sm">{describeAgent(s.userAgent)} {s.current && <Badge tone="success">This device</Badge>}</p>
              <p className="text-xs text-muted">{s.ip ?? 'Unknown IP'} · signed in {formatDateTime(s.createdAt)} · last active {formatDateTime(s.lastSeenAt)}</p>
            </div>
            {!s.current && <Button size="sm" onClick={() => setRevoke(s)}>Sign out</Button>}
          </li>
        ))}
      </ul>
      <ConfirmDialog open={!!revoke} onCancel={() => setRevoke(null)} onConfirm={() => revoke && m.mutate(revoke.id)} loading={m.isPending}
        title="Sign out this session?" message={`${describeAgent(revoke?.userAgent ?? null)} will need to sign in again.`} confirmLabel="Sign out" danger />
    </Card>
  );
}

export function AccountPage() {
  const { me } = useAuth();
  const toast = useToast();
  const [v, setV] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null); setErrors({});
    if (v.newPassword !== v.confirm) { setErrors({ confirm: 'Passwords do not match' }); return; }
    setSaving(true);
    try {
      await api('/api/auth/change-password', { method: 'POST', body: { currentPassword: v.currentPassword, newPassword: v.newPassword } });
      setV({ currentPassword: '', newPassword: '', confirm: '' });
      toast('success', 'Password changed. Other sessions have been signed out.');
    } catch (err) {
      if (err instanceof ApiError) { setErrors(err.fields ?? {}); setError(err.message); } else setError('Could not change password.');
    } finally { setSaving(false); }
  };
  if (!me) return null;
  return (
    <>
      <PageHeader title="Account & security" crumbs={[{ label: 'Home', to: '/' }, { label: 'Account' }]} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Profile" />
          <dl className="grid gap-3 p-4 text-sm">
            <div><dt className="text-xs text-muted">Name</dt><dd>{me.user.fullName}</dd></div>
            <div><dt className="text-xs text-muted">Email</dt><dd>{me.user.email}</dd></div>
            {me.activeCompany && <div><dt className="text-xs text-muted">Role in {me.activeCompany.companyName}</dt><dd>{ROLE_LABELS[me.activeCompany.role]}</dd></div>}
          </dl>
        </Card>
        <Card>
          <CardHeader title="Change password" description="At least 12 characters with upper and lower case letters and a number." />
          <form onSubmit={submit} noValidate className="space-y-4 p-4">
            {error && <Alert>{error}</Alert>}
            <Field label="Current password" required error={errors.currentPassword}>{(p) => <Input {...p} type="password" autoComplete="current-password" value={v.currentPassword} onChange={(e) => setV({ ...v, currentPassword: e.target.value })} />}</Field>
            <Field label="New password" required error={errors.newPassword}>{(p) => <Input {...p} type="password" autoComplete="new-password" value={v.newPassword} onChange={(e) => setV({ ...v, newPassword: e.target.value })} />}</Field>
            <Field label="Confirm new password" required error={errors.confirm}>{(p) => <Input {...p} type="password" autoComplete="new-password" value={v.confirm} onChange={(e) => setV({ ...v, confirm: e.target.value })} />}</Field>
            <Button type="submit" variant="primary" loading={saving} disabled={!v.currentPassword || !v.newPassword}>Update password</Button>
          </form>
        </Card>
        <MfaCard />
        <SessionsCard />
        <MyDataCard />
      </div>
    </>
  );
}

/** Right of access: the employee downloads everything PeopleOS holds about them (audited). */
function MyDataCard() {
  const { me } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!me?.employeeId) return null;
  const download = async () => {
    setBusy(true);
    try {
      await downloadFile('/api/me/personal-data', 'personal-data.json');
      toast('success', 'Your data has been downloaded.');
    } catch (e) {
      toast('error', errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader title="Your personal data" description="Download a copy of the personal data PeopleOS holds about you: profile, contacts, leave, attendance, pay, learning, documents list and more, as a JSON file. Each download is recorded in the audit log." />
      <div className="p-4">
        <Button icon={<Download className="size-4" />} loading={busy} onClick={() => void download()}>Download my data</Button>
      </div>
    </Card>
  );
}
