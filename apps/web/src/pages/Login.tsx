import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { AuthOptions, MeResponse, MfaChallengeResponse } from '@peopleos/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Button } from '../components/ui/Button';
import { Alert } from '../components/ui/Feedback';
import { Field, Input } from '../components/ui/Form';
import { Check } from 'lucide-react';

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
  const options = useQuery({ queryKey: ['auth-options'], queryFn: () => api<AuthOptions>('/api/auth/options'), staleTime: 5 * 60_000 });
  const [forgot, setForgot] = useState(false);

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

  const resetByEmail = options.data?.passwordResetByEmail === true;
  return (
    <div className="grid min-h-full lg:grid-cols-[1fr_minmax(480px,560px)]">
      <div className="hero-surface relative hidden flex-col justify-between overflow-hidden p-12 text-silver lg:flex">
        <div className="pointer-events-none absolute -right-24 -top-24 size-[420px] rounded-full border border-white/[0.06]" aria-hidden />
        <div className="pointer-events-none absolute -right-8 -top-8 size-[260px] rounded-full border border-white/[0.08]" aria-hidden />
        <div className="relative flex items-center gap-3">
          <div className="brand-tile flex size-11 items-center justify-center rounded-xl text-lg font-bold text-white" aria-hidden>N</div>
          <div>
            <p className="text-sm font-semibold tracking-[0.14em] text-white">NUVYENTRA</p>
            <p className="text-xs font-medium text-[#9db5ff]">PeopleOS</p>
          </div>
        </div>
        <div className="relative max-w-md">
          <h1 className="text-[38px] font-semibold leading-[1.15] tracking-[-0.02em] text-white">Empowering People.<br />Elevating Business.</h1>
          <p className="mt-4 text-[15px] leading-relaxed text-[#c4d0e6]">
            One workspace for the full employee lifecycle, with role-based access, audit trails and tenant isolation built in from the start.
          </p>
          <ul className="mt-8 space-y-3 text-sm text-[#dbe4f3]">
            {['Leave, attendance and payroll in one place', 'Recruitment, onboarding and learning', 'Every change recorded in an audit trail'].map((t) => (
              <li key={t} className="flex items-center gap-3">
                <span className="flex size-6 items-center justify-center rounded-full bg-white/10 text-[#9db5ff]"><Check className="size-3.5" aria-hidden /></span>
                {t}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-[#8d9cb8]">© {new Date().getFullYear()} NUVYENTRA PeopleOS</p>
      </div>

      <div className="flex items-center justify-center bg-surface px-6 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <div className="flex items-center gap-2.5"><div className="brand-tile flex size-9 items-center justify-center rounded-[10px] font-bold text-white" aria-hidden>N</div><p className="text-sm font-semibold tracking-[0.12em] text-ink">NUVYENTRA PeopleOS</p></div>
          </div>
          {forgot ? <ForgotPassword initialEmail={email} onBack={() => setForgot(false)} /> : <>
          <h2 className="text-[26px] font-semibold tracking-[-0.015em]">{challenge ? 'Two-factor verification' : 'Sign in'}</h2>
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
            <Button type="submit" variant="primary" className="h-10 w-full" loading={loading} disabled={challenge ? code.length < 6 : !email || !password}>{challenge ? 'Verify' : 'Sign in'}</Button>
            {challenge && <Button className="w-full" variant="ghost" onClick={() => { setChallenge(null); setCode(''); setError(null); }}>Use a different account</Button>}
          </form>
          {!challenge && (resetByEmail
            ? <Button variant="ghost" className="mt-4 w-full" onClick={() => { setError(null); setForgot(true); }}>Forgot password?</Button>
            : <p className="mt-6 text-xs leading-relaxed text-muted">Forgot your password? Ask your company administrator for a reset link.</p>)}
          </>}
        </div>
      </div>
    </div>
  );
}

function ForgotPassword({ initialEmail, onBack }: { initialEmail: string; onBack: () => void }) {
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const r = await api<{ message: string }>('/api/auth/forgot-password', { method: 'POST', body: { email } });
      setSent(r.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the request. Please try again.');
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      <h2 className="text-[26px] font-semibold tracking-[-0.015em]">Reset your password</h2>
      <p className="mt-1 text-sm text-muted">We will email a one-time link to your work address. It expires after 2 hours.</p>
      {sent ? (
        <div className="mt-7 space-y-4">
          <Alert tone="success">{sent} Check your inbox, and your spam folder.</Alert>
          <Button variant="primary" className="h-10 w-full" onClick={onBack}>Back to sign in</Button>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-7 space-y-4" noValidate>
          {error && <Alert>{error}</Alert>}
          <Field label="Work email" required>
            {(p) => <Input {...p} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />}
          </Field>
          <Button type="submit" variant="primary" className="h-10 w-full" loading={loading} disabled={!email.includes('@')}>Email me a reset link</Button>
          <Button className="w-full" variant="ghost" onClick={onBack}>Back to sign in</Button>
        </form>
      )}
    </>
  );
}
