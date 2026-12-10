import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import type { EmployeeSummary, Paginated } from '@peopleos/shared';
import { api, qs } from '../lib/api';
import { Input } from './ui/Form';

/** Async combobox for choosing an employee (e.g. reporting manager). */
export function EmployeePicker({ id, value, onChange, excludeId, invalid, describedBy }: {
  id: string; value: { id: string; label: string } | null; onChange: (v: { id: string; label: string } | null) => void;
  excludeId?: string; invalid?: boolean; describedBy?: string;
}) {
  const [term, setTerm] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  useEffect(() => { const t = setTimeout(() => setDebounced(term.trim()), 250); return () => clearTimeout(t); }, [term]);
  const { data, isFetching } = useQuery({
    queryKey: ['employee-picker', debounced],
    queryFn: ({ signal }) => api<Paginated<EmployeeSummary>>(`/api/employees${qs({ search: debounced, pageSize: 8 })}`, { signal }),
    enabled: open,
  });
  const options = (data?.items ?? []).filter((e) => e.id !== excludeId && e.status !== 'EXITED');
  const listId = `${id}-list`;

  if (value) {
    return (
      <div className="flex h-9 items-center justify-between rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm">
        <span id={id} className="truncate">{value.label}</span>
        <button type="button" onClick={() => onChange(null)} aria-label={`Remove ${value.label}`} className="text-muted hover:text-ink"><X className="size-4" /></button>
      </div>
    );
  }
  const choose = (e: EmployeeSummary) => { onChange({ id: e.id, label: `${e.fullName} (${e.employeeCode})` }); setOpen(false); setTerm(''); };
  return (
    <div className="relative">
      <Input id={id} role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-invalid={invalid || undefined}
        aria-describedby={describedBy} placeholder="Search by name or ID" value={term}
        aria-activedescendant={open && options[active] ? `${listId}-${options[active].id}` : undefined}
        onChange={(e) => { setTerm(e.target.value); setOpen(true); setActive(0); }}
        onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, options.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === 'Enter' && open && options[active]) { e.preventDefault(); choose(options[active]); }
          if (e.key === 'Escape') setOpen(false);
        }} />
      {open && (
        <ul id={listId} role="listbox" className="absolute left-0 right-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-[var(--radius-control)] border border-line bg-surface py-1 shadow-[var(--shadow-pop)]">
          {options.length === 0 ? <li className="px-3 py-2 text-sm text-muted">{isFetching ? 'Searching…' : 'No matching employees'}</li>
            : options.map((e, i) => (
              <li key={e.id} id={`${listId}-${e.id}`} role="option" aria-selected={i === active}
                onMouseDown={(ev) => { ev.preventDefault(); choose(e); }} onMouseEnter={() => setActive(i)}
                className={`cursor-pointer px-3 py-1.5 text-sm ${i === active ? 'bg-accent-soft' : ''}`}>
                {e.fullName} <span className="text-muted">· {e.employeeCode}{e.designationTitle ? ` · ${e.designationTitle}` : ''}</span>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
