import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import type { NotificationItem } from '@peopleos/shared';
import { api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { IconButton } from '../ui/Button';
import { Popover } from './Menu';

export function NotificationsMenu() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ unread: number; items: NotificationItem[] }>('/api/notifications'),
    refetchInterval: 60_000,
  });
  const markAll = useMutation({ mutationFn: () => api('/api/notifications/read-all', { method: 'POST', body: {} }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const markOne = useMutation({ mutationFn: (id: string) => api(`/api/notifications/${id}/read`, { method: 'POST', body: {} }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const unread = data?.unread ?? 0;
  return (
    <Popover label="Notifications" width="w-[min(22rem,calc(100vw-1.5rem))]" trigger={(p) => (
      <div className="relative">
        <IconButton label={unread ? `Notifications, ${unread} unread` : 'Notifications'} {...p}><Bell className="size-[18px]" /></IconButton>
        {unread > 0 && <span className="pointer-events-none absolute right-1.5 top-1.5 flex min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-4 text-white" aria-hidden>{unread > 9 ? '9+' : unread}</span>}
      </div>
    )}>
      {(close) => (
        <div>
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <p className="text-sm font-semibold">Notifications</p>
            {unread > 0 && <button type="button" onClick={() => markAll.mutate()} className="text-xs text-muted hover:text-ink hover:underline">Mark all as read</button>}
          </div>
          {!data?.items.length ? (
            <div className="px-4 py-6 text-center"><p className="text-sm text-ink">You're all caught up</p><p className="mt-1 text-xs text-muted">Approvals and updates about your requests appear here.</p></div>
          ) : (
            <ul className="max-h-96 divide-y divide-line overflow-y-auto">
              {data.items.map((n) => (
                <li key={n.id}>
                  <button type="button" onClick={() => { if (!n.readAt) markOne.mutate(n.id); close(); if (n.link) navigate(n.link); }}
                    className="flex w-full gap-2.5 px-4 py-3 text-left hover:bg-surface-2">
                    <span className={`mt-1.5 size-2 shrink-0 rounded-full ${n.readAt ? 'bg-transparent' : 'bg-series-1'}`} aria-hidden />
                    <span className="min-w-0">
                      <span className={`block text-sm ${n.readAt ? 'text-muted' : 'font-medium text-ink'}`}>{n.title}</span>
                      {n.body && <span className="block text-xs text-muted">{n.body}</span>}
                      <span className="mt-0.5 block text-[11px] text-muted">{formatDateTime(n.createdAt)}{!n.readAt && <span className="sr-only"> · unread</span>}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Popover>
  );
}
