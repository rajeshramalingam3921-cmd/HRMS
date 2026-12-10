import { useNavigate } from 'react-router-dom';
import { Bell, Building2, Check, ChevronDown, KeyRound, LogOut, Menu, Moon, Sun } from 'lucide-react';
import { ROLE_LABELS } from '@peopleos/shared';
import { useAuth } from '../../lib/auth';
import { initials } from '../../lib/format';
import { useTheme } from '../../lib/theme';
import { IconButton } from '../ui/Button';
import { useToast } from '../ui/Toast';
import { GlobalSearch } from './GlobalSearch';
import { MenuItem, Popover } from './Menu';

export function Topbar({ onOpenMobileNav }: { onOpenMobileNav: () => void }) {
  const { me, logout, switchCompany } = useAuth();
  const { dark, toggle } = useTheme();
  const navigate = useNavigate();
  const toast = useToast();
  if (!me) return null;
  const company = me.activeCompany;

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-surface/95 px-3 backdrop-blur sm:px-5">
      <IconButton label="Open navigation" onClick={onOpenMobileNav} className="lg:hidden"><Menu className="size-5" /></IconButton>
      <GlobalSearch />
      <div className="ml-auto flex items-center gap-1">
        {me.memberships.length > 1 && (
          <Popover label="Switch company" width="w-72" trigger={(p) => (
            <button type="button" {...p} className="hidden h-9 items-center gap-2 rounded-[var(--radius-control)] px-2.5 text-sm text-ink hover:bg-accent-soft md:flex">
              <Building2 className="size-4 text-muted" aria-hidden />
              <span className="max-w-40 truncate">{company?.companyName ?? 'Select company'}</span>
              <ChevronDown className="size-3.5 text-muted" aria-hidden />
            </button>
          )}>
            {(close) => (
              <div className="py-1">
                <p className="px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Companies</p>
                {me.memberships.map((m) => (
                  <MenuItem key={m.companyId} icon={m.companyId === company?.companyId ? <Check className="size-4 text-success" /> : <span className="size-4" />}
                    onClick={async () => {
                      close();
                      if (m.companyId === company?.companyId) return;
                      try { await switchCompany(m.companyId); navigate('/'); toast('success', `Switched to ${m.companyName}`); }
                      catch (e) { toast('error', (e as Error).message); }
                    }}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{m.companyName}</span>
                      <span className="block text-xs text-muted">{ROLE_LABELS[m.role]}</span>
                    </span>
                  </MenuItem>
                ))}
              </div>
            )}
          </Popover>
        )}
        <IconButton label={dark ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggle}>
          {dark ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
        </IconButton>
        <Popover label="Notifications" width="w-80" trigger={(p) => (
          <IconButton label="Notifications" {...p}><Bell className="size-[18px]" /></IconButton>
        )}>
          {() => (
            <div>
              <p className="border-b border-line px-4 py-2.5 text-sm font-semibold">Notifications</p>
              <div className="px-4 py-6 text-center">
                <p className="text-sm text-ink">You're all caught up</p>
                <p className="mt-1 text-xs text-muted">Approval and request notifications will appear here once the leave and attendance modules are enabled.</p>
              </div>
            </div>
          )}
        </Popover>
        <Popover label="Account menu" width="w-64" trigger={(p) => (
          <button type="button" {...p} aria-label="Account menu" className="ml-1 flex items-center gap-2 rounded-[var(--radius-control)] p-1 pr-2 hover:bg-accent-soft">
            <span className="flex size-7 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-on-primary" aria-hidden>{initials(me.user.fullName)}</span>
            <ChevronDown className="hidden size-3.5 text-muted sm:block" aria-hidden />
          </button>
        )}>
          {(close) => (
            <div>
              <div className="border-b border-line px-3.5 py-3">
                <p className="truncate text-sm font-medium">{me.user.fullName}</p>
                <p className="truncate text-xs text-muted">{me.user.email}</p>
                {company && <p className="mt-1 text-xs text-muted">{ROLE_LABELS[company.role]} · {company.companyName}</p>}
              </div>
              <div className="py-1">
                {me.employeeId && <MenuItem onClick={() => { close(); navigate(`/employees/${me.employeeId}`); }} icon={<span className="size-4" />}>My profile</MenuItem>}
                <MenuItem icon={<KeyRound className="size-4 text-muted" />} onClick={() => { close(); navigate('/account'); }}>Account &amp; security</MenuItem>
                <MenuItem danger icon={<LogOut className="size-4" />} onClick={async () => { close(); await logout(); navigate('/login'); }}>Sign out</MenuItem>
              </div>
            </div>
          )}
        </Popover>
      </div>
    </header>
  );
}
