import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MeResponse, Permission } from '@peopleos/shared';
import { api, ApiError, setCsrfToken, setUnauthorizedHandler } from './api';

interface AuthValue {
  me: MeResponse | null;
  loading: boolean;
  can: (p: Permission) => boolean;
  setMe: (me: MeResponse | null) => void;
  logout: () => Promise<void>;
  switchCompany: (companyId: string) => Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api<MeResponse>('/api/auth/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 5 * 60_000,
    retry: false,
  });
  const me = meQuery.data ?? null;
  useEffect(() => setCsrfToken(me?.csrfToken ?? null), [me]);

  const setMe = useCallback((next: MeResponse | null) => {
    setCsrfToken(next?.csrfToken ?? null);
    // Update 'me' in place: qc.clear() would detach the mounted observer, which then keeps
    // serving the signed-out user's data. Other cached data is dropped on sign-out.
    qc.setQueryData(['me'], next);
    if (!next) qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
  }, [qc]);

  useEffect(() => setUnauthorizedHandler(() => setMe(null)), [setMe]);

  const value = useMemo<AuthValue>(() => ({
    me,
    loading: meQuery.isPending,
    can: (p) => !!me?.permissions.includes(p),
    setMe,
    logout: async () => {
      try { await api('/api/auth/logout', { method: 'POST', body: {} }); } finally { setMe(null); }
    },
    switchCompany: async (companyId) => {
      const next = await api<MeResponse>('/api/auth/switch-company', { method: 'POST', body: { companyId } });
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
      setMe(next);
    },
  }), [me, meQuery.isPending, setMe, qc]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
