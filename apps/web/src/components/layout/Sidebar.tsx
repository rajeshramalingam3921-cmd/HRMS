import { NavLink } from 'react-router-dom';
import clsx from 'clsx';
import { PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { NAV_SECTIONS } from './nav';

export function BrandMark({ compact }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-silver text-[15px] font-bold text-navy" aria-hidden>N</div>
      {!compact && (
        <div className="leading-tight">
          <p className="text-[13px] font-semibold tracking-[0.08em] text-white">NUVYENTRA</p>
          <p className="text-[11px] text-sidebar-text">PeopleOS</p>
        </div>
      )}
    </div>
  );
}

export function Sidebar({ collapsed, onToggle, mobileOpen, onMobileClose }: {
  collapsed: boolean; onToggle: () => void; mobileOpen: boolean; onMobileClose: () => void;
}) {
  const { can } = useAuth();
  const content = (isMobile: boolean) => {
    const compact = collapsed && !isMobile;
    return (
      <div className="flex h-full flex-col bg-sidebar text-sidebar-text">
        <div className={clsx('flex h-14 items-center border-b border-white/10', compact ? 'justify-center px-2' : 'justify-between px-4')}>
          <BrandMark compact={compact} />
          {isMobile && (
            <button type="button" onClick={onMobileClose} aria-label="Close navigation" className="rounded p-1.5 hover:bg-white/10"><X className="size-4" /></button>
          )}
        </div>
        <nav aria-label="Main" className="flex-1 overflow-y-auto px-2 py-3">
          {NAV_SECTIONS.map((section) => {
            const items = section.items.filter((i) => (!i.permission || can(i.permission)) && (!i.anyOf || i.anyOf.some((x) => can(x))));
            if (!items.length) return null;
            return (
              <div key={section.title} className="mb-4">
                {!compact && <p className="mb-1 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-sidebar-text/60">{section.title}</p>}
                <ul className="space-y-0.5">
                  {items.map((item) => (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        end={item.to === '/'}
                        onClick={isMobile ? onMobileClose : undefined}
                        title={compact ? item.label : undefined}
                        className={({ isActive }) => clsx(
                          'flex items-center gap-2.5 rounded-md text-[13.5px] transition-colors',
                          compact ? 'justify-center px-0 py-2' : 'px-2.5 py-1.5',
                          isActive ? 'bg-sidebar-active font-medium text-white' : 'hover:bg-white/5 hover:text-white',
                          item.planned && !isActive && 'text-sidebar-text/70',
                        )}
                      >
                        <item.icon className="size-[17px] shrink-0" aria-hidden />
                        {compact ? <span className="sr-only">{item.label}</span> : <span className="flex-1 truncate">{item.label}</span>}
                        {!compact && item.planned && <span className="rounded bg-white/10 px-1.5 py-px text-[10px] font-medium uppercase tracking-wide">Planned</span>}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </nav>
        {!isMobile && (
          <div className="border-t border-white/10 p-2">
            <button type="button" onClick={onToggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className={clsx('flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] hover:bg-white/5 hover:text-white', collapsed && 'justify-center px-0')}>
              {collapsed ? <PanelLeftOpen className="size-4" aria-hidden /> : <><PanelLeftClose className="size-4" aria-hidden /> Collapse</>}
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <aside className={clsx('hidden shrink-0 transition-[width] duration-200 lg:block', collapsed ? 'w-[64px]' : 'w-[240px]')}>
        <div className={clsx('fixed inset-y-0 left-0 transition-[width] duration-200', collapsed ? 'w-[64px]' : 'w-[240px]')}>{content(false)}</div>
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <div className="absolute inset-0 bg-navy/50" onClick={onMobileClose} aria-hidden />
          <div className="absolute inset-y-0 left-0 w-[260px] shadow-[var(--shadow-pop)]">{content(true)}</div>
        </div>
      )}
    </>
  );
}
