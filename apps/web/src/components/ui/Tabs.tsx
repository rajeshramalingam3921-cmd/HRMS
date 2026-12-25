import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';

export interface TabDef<T extends string> { id: T; label: string; count?: number }

/** Accessible tab list (arrow-key navigation). The active tab is kept in the URL (?tab=) so it can be linked to. */
export function useUrlTab<T extends string>(tabs: TabDef<T>[], fallback: T): [T, (t: T) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab') as T | null;
  const active = raw && tabs.some((t) => t.id === raw) ? raw : fallback;
  const set = (t: T) => setParams((p) => { const n = new URLSearchParams(p); n.set('tab', t); return n; }, { replace: true });
  return [active, set];
}

export function Tabs<T extends string>({ tabs, active, onChange, label }: { tabs: TabDef<T>[]; active: T; onChange: (t: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="mb-4 flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t, i) => (
        <button key={t.id} role="tab" type="button" id={`tab-${t.id}`} aria-selected={active === t.id} aria-controls={`panel-${t.id}`}
          tabIndex={active === t.id ? 0 : -1}
          onClick={() => onChange(t.id)}
          onKeyDown={(ev) => {
            if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
            const n = tabs[(i + (ev.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]!;
            onChange(n.id); document.getElementById(`tab-${n.id}`)?.focus();
          }}
          className={`-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap ${active === t.id ? 'border-primary text-primary' : 'border-transparent text-muted hover:border-line-strong hover:text-ink'}`}>
          {t.label}
          {!!t.count && <span className="rounded-full bg-primary-soft px-1.5 text-[11px] font-semibold leading-4 text-primary">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ id, children }: { id: string; children: ReactNode }) {
  return <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`}>{children}</div>;
}
