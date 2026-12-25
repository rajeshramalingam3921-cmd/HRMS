import { useState } from 'react';
import { Outlet } from 'react-router-dom';
import { FlaskConical } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';

export function AppShell() {
  const { me } = useAuth();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('pos-sidebar') === 'collapsed');
  const [mobileOpen, setMobileOpen] = useState(false);
  const toggle = () => setCollapsed((c) => {
    localStorage.setItem('pos-sidebar', c ? 'expanded' : 'collapsed');
    return !c;
  });
  return (
    <div className="flex min-h-full">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">Skip to content</a>
      <Sidebar collapsed={collapsed} onToggle={toggle} mobileOpen={mobileOpen} onMobileClose={() => setMobileOpen(false)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar onOpenMobileNav={() => setMobileOpen(true)} />
        {me?.activeCompany?.isDemo && (
          <div className="flex items-center gap-2 border-b border-warning/15 bg-warning-soft px-6 py-1.5 text-[13px] text-warning" role="note">
            <FlaskConical className="size-4" aria-hidden />
            <span><strong className="font-semibold">Demo data.</strong> This company contains sample records for evaluation only.</span>
          </div>
        )}
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-7 focus:outline-none sm:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
