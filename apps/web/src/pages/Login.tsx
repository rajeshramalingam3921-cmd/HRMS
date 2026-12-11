import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import type { MeResponse, MfaChallengeResponse } from '@peopleos/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Button } from '../components/ui/Button';
import { Alert } from '../components/ui/Feedback';
import { Field, Input } from '../components/ui/Form';

export function LoginPage() {
  const { me, setMe } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const from = (location.state as { from?: string } | null)?.from ?? '/';

  if (me) return <Navigate to={from} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (challenge) {
        const next = await api<MeResponse>('/api/auth/mfa/verify', { method: 'POST', body: { challengeToken: challenge, code } });
        setMe(next);
        navigate(from, { replace: true });
        return;
      }
      const res = await api<MeResponse | MfaChallengeResponse>('/api/auth/login', { method: 'POST', body: { email, password } });
      if ('mfaRequired' in res) {
        setChallenge(res.challengeToken);
        setPassword('');
        return;
      }
      setMe(res);
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-in failed. Please try again.');
      if (challenge) setCode(''); else setPassword('');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid min-h-full lg:grid-cols-[1fr_minmax(480px,560px)]">
      <div className="relative hidden flex-col justify-between overflow-hidden bg-navy p-12 text-silver lg:flex">
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-xl bg-silver text-lg font-bold text-navy" aria-hidden>N</div>
          <div>
            <p className="text-sm font-semibold tracking-[0.12em] text-white">NUVYENTRA</p>
            <p className="text-xs text-silver/70">PeopleOS</p>
          </div>
        </div>
        <div className="max-w-md">
          <h1 className="text-[34px] font-semibold leading-tight tracking-tight text-white">Empowering People.<br />Elevating Business.</h1>
          <p className="mt-4 text-[15px] leading-relaxed text-silver/80">
            One workspace for the full employee lifecycle, with role-based access, audit trails and tenant isolation built in from the start.
          </p>
        </div>
        <p className="text-xs text-silver/50">© {new Date().getFullYear()} NUVYENTRA PeopleOS</p>
      </div>

      <div className="flex items-center justify-center bg-surface px-6 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <p className="text-sm font-semibold tracking-[0.12em] text-navy dark:text-silver">NUVYENTRA PeopleOS</p>
          </div>
          <h2 className="text-2xl font-semibold tracking-tight">{challenge ? 'Two-factor verification' : 'Sign in'}</h2>
          <p className="mt-1 text-sm text-muted">{challenge ? 'Enter the 6-digit code from your authenticator app, or a recovery code.' : 'Use your work email and password.'}</p>
          <form onSubmit={submit} className="mt-7 space-y-4" noValidate>
            {error && <Alert>{error}</Alert>}
            {challenge ? (
              <Field label="Verification code" required>
                {(p) => <Input {...p} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} autoFocus maxLength={20} />}
              </Field>
            ) : (
              <>
                <Field label="Work email" required>
                  {(p) => <Input {...p} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />}
                </Field>
                <Field label="Password" required>
                  {(p) => <Input {...p} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
                </Field>
              </>
            )}
            <Button type="submit" variant="primary" className="w-full" loading={loading} disabled={challenge ? code.length < 6 : !email || !password}>{challenge ? 'Verify' : 'Sign in'}</Button>
            {challenge && <Button className="w-full" variant="ghost" onClick={() => { setChallenge(null); setCode(''); setError(null); }}>Use a different account</Button>}
          </form>
          <p className="mt-6 text-xs leading-relaxed text-muted">
            Forgot your password? Ask your company administrator for a reset link. PeopleOS does not send email yet.
          </p>
        </div>
      </div>
    </div>
  );
}
