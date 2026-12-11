import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { Button } from '../components/ui/Button';
import { Alert } from '../components/ui/Feedback';
import { Field, Input } from '../components/ui/Form';

/** Public page for invite and reset links. The token is in the URL fragment so it never reaches server logs. */
export function ResetPasswordPage() {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null); setErrors({});
    if (pw !== confirm) { setErrors({ confirm: 'Passwords do not match' }); return; }
    setLoading(true);
    try {
      await api('/api/auth/reset-password', { method: 'POST', body: { token, newPassword: pw } });
      history.replaceState(null, '', window.location.pathname); // drop token from the address bar
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError) { setError(err.message); setErrors(err.fields ?? {}); } else setError('Could not set password.');
    } finally { setLoading(false); }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-surface px-6 py-12">
      <div className="w-full max-w-sm">
        <p className="mb-8 text-sm font-semibold tracking-[0.12em] text-navy dark:text-silver">NUVYENTRA PeopleOS</p>
        <h1 className="text-2xl font-semibold tracking-tight">Set your password</h1>
        {done ? (
          <div className="mt-6 space-y-4">
            <Alert tone="success" title="Password saved">You can now sign in with your new password.</Alert>
            <Link to="/login" className="inline-flex h-9 w-full items-center justify-center rounded-[var(--radius-control)] bg-primary text-sm font-medium text-on-primary">Go to sign in</Link>
          </div>
        ) : !token ? (
          <div className="mt-6"><Alert>This link is incomplete. Ask your administrator for a new one.</Alert></div>
        ) : (
          <form onSubmit={submit} noValidate className="mt-6 space-y-4">
            {error && <Alert>{error}</Alert>}
            <Field label="New password" required error={errors.newPassword} hint="At least 12 characters, with upper and lower case letters and a number">
              {(p) => <Input {...p} type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />}
            </Field>
            <Field label="Confirm password" required error={errors.confirm}>
              {(p) => <Input {...p} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
            </Field>
            <Button type="submit" variant="primary" className="w-full" loading={loading} disabled={!pw || !confirm}>Save password</Button>
          </form>
        )}
      </div>
    </div>
  );
}
