import { useEffect, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';

/** Disclosure-style popover: closes on outside click, Escape (returning focus), or item selection. */
export function Popover({ trigger, children, align = 'right', width = 'w-64', label }: {
  trigger: (props: { onClick: () => void; 'aria-expanded': boolean; 'aria-haspopup': true; 'aria-controls': string }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  width?: string;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = `pop-${label.replace(/\s+/g, '-').toLowerCase()}`;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        root.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return (
    <div ref={root} className="relative">
      {trigger({ onClick: () => setOpen((o) => !o), 'aria-expanded': open, 'aria-haspopup': true, 'aria-controls': id })}
      {open && (
        <div id={id} role="region" aria-label={label}
          className={clsx('absolute top-full z-40 mt-2 overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-pop)]', width, align === 'right' ? 'right-0' : 'left-0')}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ icon, children, onClick, danger }: { icon?: ReactNode; children: ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick}
      className={clsx('flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm hover:bg-accent-soft', danger ? 'text-danger' : 'text-ink')}>
      {icon}
      {children}
    </button>
  );
}
