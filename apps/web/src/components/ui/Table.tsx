import type { ReactNode } from 'react';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react';
import { formatNumber } from '../../lib/format';
import { Skeleton } from './Feedback';

export function Table({ children, caption }: { children: ReactNode; caption: string }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

export function Th({ children, className, sort, onSort }: {
  children: ReactNode; className?: string; sort?: 'asc' | 'desc' | null; onSort?: () => void;
}) {
  const aria = sort === 'asc' ? 'ascending' : sort === 'desc' ? 'descending' : onSort ? 'none' : undefined;
  return (
    <th scope="col" aria-sort={aria} className={clsx('border-b border-line bg-surface-2 px-4 py-2.5 text-left text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted whitespace-nowrap', className)}>
      {onSort ? (
        <button type="button" onClick={onSort} className="inline-flex items-center gap-1 uppercase hover:text-ink">
          {children}
          {sort === 'asc' && <ArrowUp className="size-3" aria-hidden />}
          {sort === 'desc' && <ArrowDown className="size-3" aria-hidden />}
        </button>
      ) : children}
    </th>
  );
}

export function Td({ children, className }: { children?: ReactNode; className?: string }) {
  return <td className={clsx('border-b border-line px-4 py-3 align-middle', className)}>{children}</td>;
}

export function SkeletonRows({ cols, rows = 6 }: { cols: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, r) => (
        <tr key={r}>
          {Array.from({ length: cols }, (_, c) => (
            <td key={c} className="border-b border-line px-4 py-3.5"><Skeleton className="h-3.5 w-3/4" /></td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between gap-3 px-4 py-3 text-[13px] text-muted">
      <p aria-live="polite">{formatNumber(from)}–{formatNumber(to)} of {formatNumber(total)}</p>
      <div className="flex items-center gap-1">
        <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"
          className="inline-flex size-8 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface hover:bg-surface-2 disabled:opacity-40">
          <ChevronLeft className="size-4" />
        </button>
        <span className="px-2">Page {page} of {pages}</span>
        <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page"
          className="inline-flex size-8 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface hover:bg-surface-2 disabled:opacity-40">
          <ChevronRight className="size-4" />
        </button>
      </div>
    </nav>
  );
}
