import { NavLink } from 'react-router-dom';
import clsx from 'clsx';
import { PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { NAV_SECTIONS } from './nav';

export function BrandMark({ compact }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="brand-tile flex size-9 shrink-0 items-center justify-center rounded-[10px] text-[16px] font-bold text-white" aria-hidden>N</div>
      {!compact && (
        <div className="leading-tight">
          <p className="text-[13px] font-semibold tracking-[0.12em] text-white">NUVYENTRA</p>
          <p className="text-[11.5px] font-medium text-sidebar-accent">PeopleOS</p>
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
      <div className="sidebar-surface flex h-full flex-col text-sidebar-text">
        <div className={clsx('flex h-16 items-center border-b border-white/[0.07]', compact ? 'justify-center px-2' : 'justify-between px-4')}>
          <BrandMark compact={compact} />
          {isMobile && (
            <button type="button" onClick={onMobileClose} aria-label="Close navigation" className="rounded-md p-1.5 hover:bg-white/10"><X className="size-4" /></button>
          )}
        </div>
        <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-4">
          {NAV_SECTIONS.map((section) => {
            const items = section.items.filter((i) => (!i.permission || can(i.permission)) && (!i.anyOf || i.anyOf.some((x) => can(x))));
            if (!items.length) return null;
            return (
              <div key={section.title} className="mb-5">
                {!compact && <p className="mb-1.5 px-3 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-sidebar-text/55">{section.title}</p>}
                <ul className="space-y-0.5">
                  {items.map((item) => (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        end={item.to === '/'}
                        onClick={isMobile ? onMobileClose : undefined}
                        title={compact ? item.label : undefined}
                        className={({ isActive }) => clsx(
                          'relative flex items-center gap-3 rounded-lg text-[13.5px] transition-colors',
                          compact ? 'justify-center px-0 py-2.5' : 'px-3 py-2',
                          isActive
                            ? 'bg-sidebar-active font-medium text-white before:absolute before:inset-y-2 before:-left-3 before:w-[3px] before:rounded-r-full before:bg-sidebar-accent'
                            : 'hover:bg-white/[0.06] hover:text-white',
                        )}
                      >
                        <item.icon className="size-[18px] shrink-0 opacity-90" aria-hidden />
                        {compact ? <span className="sr-only">{item.label}</span> : <span className="flex-1 truncate">{item.label}</span>}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </nav>
        {!isMobile && (
          <div className="border-t border-white/[0.07] p-3">
            <button type="button" onClick={onToggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className={clsx('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[13px] hover:bg-white/[0.06] hover:text-white', collapsed && 'justify-center px-0')}>
              {collapsed ? <PanelLeftOpen className="size-4" aria-hidden /> : <><PanelLeftClose className="size-4" aria-hidden /> Collapse</>}
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <aside className={clsx('hidden shrink-0 transition-[width] duration-200 lg:block', collapsed ? 'w-[72px]' : 'w-[256px]')}>
        <div className={clsx('fixed inset-y-0 left-0 transition-[width] duration-200', collapsed ? 'w-[72px]' : 'w-[256px]')}>{content(false)}</div>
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
