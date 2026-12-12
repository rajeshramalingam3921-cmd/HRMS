import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Network, Search, User } from 'lucide-react';
import type { SearchResult } from '@peopleos/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';

function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** Combobox-pattern global search over records the user is authorised to see (filtered server-side). */
export function GlobalSearch() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const q = useDebounced(term.trim());
  const enabled = can('employee.read') && q.length >= 2;
  const { data, isFetching } = useQuery({
    queryKey: ['search', q],
    queryFn: ({ signal }) => api<SearchResult>(`/api/search${qs({ q })}`, { signal }),
    enabled,
  });

  const results = [
    ...(data?.employees ?? []).map((e) => ({ key: `e-${e.id}`, icon: User, label: e.fullName, sub: [e.employeeCode, e.designationTitle].filter(Boolean).join(' · '), to: `/employees/${e.id}` })),
    ...(data?.departments ?? []).map((d) => ({ key: `d-${d.id}`, icon: Network, label: d.name, sub: 'Department', to: `/employees?departmentId=${d.id}` })),
  ];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); inputRef.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const go = (to: string) => { navigate(to); setOpen(false); setTerm(''); inputRef.current?.blur(); };
  const showList = open && enabled;

  if (!can('employee.read')) return null;
  return (
    <div className="relative w-full max-w-md">
      <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        aria-expanded={showList}
        aria-controls="global-search-results"
        aria-activedescendant={showList && results[active] ? `gs-${results[active].key}` : undefined}
        aria-label="Search employees and departments"
        placeholder="Search people, IDs, departments…"
        value={term}
        onChange={(e) => { setTerm(e.target.value); setOpen(true); setActive(0); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === 'Enter' && results[active]) { e.preventDefault(); go(results[active].to); }
          if (e.key === 'Escape') { setOpen(false); }
        }}
        className="h-10 w-full rounded-full border border-line bg-surface-2 pl-10 pr-14 text-sm text-ink placeholder:text-muted focus:border-focus focus:bg-surface focus:outline-none focus:ring-2 focus:ring-focus/30"
      />
      <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-md border border-line bg-surface px-1.5 py-px text-[11px] font-medium text-muted sm:block">Ctrl K</kbd>
      {showList && (
        <ul id="global-search-results" role="listbox" aria-label="Search results"
          className="absolute left-0 right-0 top-full z-40 mt-2 max-h-96 overflow-y-auto rounded-[var(--radius-card)] border border-line bg-surface py-1 shadow-[var(--shadow-pop)]">
          {results.length === 0 ? (
            <li className="px-3.5 py-3 text-sm text-muted">{isFetching ? 'Searching…' : `No matches for "${q}"`}</li>
          ) : results.map((r, i) => (
            <li key={r.key} id={`gs-${r.key}`} role="option" aria-selected={i === active}
              onMouseDown={(e) => { e.preventDefault(); go(r.to); }} onMouseEnter={() => setActive(i)}
              className={`flex cursor-pointer items-center gap-3 px-3.5 py-2 ${i === active ? 'bg-primary-soft' : ''}`}>
              <r.icon className={`size-4 ${i === active ? 'text-primary' : 'text-muted'}`} aria-hidden />
              <div className="min-w-0">
                <p className="truncate text-sm text-ink">{r.label}</p>
                {r.sub && <p className="truncate text-xs text-muted">{r.sub}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
