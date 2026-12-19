import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import { useIdleTimeout } from '../../hooks/useIdleTimeout';
import { subscribeDbChange } from '../../api/store';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { ToastContainer } from '../ui/ToastContainer';
import { OfflineIndicator } from './OfflineIndicator';

export function AppShell({ children }: { children: ReactNode }) {
  const { session, logout } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [syncRenderTick, setSyncRenderTick] = useState(0);

  useEffect(() => {
    let raf = 0;
    const unsub = subscribeDbChange(() => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setSyncRenderTick((x) => x + 1));
    });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      unsub();
    };
  }, []);

  const handleTimeout = useCallback(() => {
    logout('Session expired after 15 minutes of inactivity');
    pushToast({
      variant: 'warning',
      title: 'Session Locked',
      message: 'Signed out automatically after 15 minutes idle.',
    });
  }, [logout, pushToast]);

  const { formatted, isWarning } = useIdleTimeout(Boolean(session), handleTimeout);

  return (
    <div className="min-h-screen flex bg-[#F5F7FA] text-[#020B2D]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-[#020B2D] focus:px-4 focus:py-2 focus:text-xs focus:font-bold focus:text-[#12D9FF] focus:outline-2 focus:outline-[#12D9FF]"
      >
        Skip to main content
      </a>
      <Sidebar mobileOpen={mobileMenuOpen} onCloseMobile={() => setMobileMenuOpen(false)} />
      <div className="flex flex-1 flex-col min-w-0">
        <TopBar
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          idleFormatted={formatted}
          idleWarning={isWarning}
        />
        <main
          id="main-content"
          tabIndex={-1}
          data-sync-tick={syncRenderTick}
          className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto outline-none"
        >
          {children}
        </main>
      </div>
      <ToastContainer />
      <OfflineIndicator />
    </div>
  );
}
