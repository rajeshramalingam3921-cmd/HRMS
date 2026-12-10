import { useState, type FormEvent } from 'react';
import { ROLE_LABELS } from '@peopleos/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { Alert } from '../components/ui/Feedback';
import { Field, Input } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { useToast } from '../components/ui/Toast';

export function AccountPage() {
  const { me } = useAuth();
  const toast = useToast();
  const [v, setV] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setErrors({});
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
            <div><dt className="text-xs text-muted">Multi-factor authentication</dt><dd className="text-muted">Not yet available. TOTP-based MFA is planned for the next security phase.</dd></div>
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
      </div>
    </>
  );
}
