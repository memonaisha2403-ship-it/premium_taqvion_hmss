import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import { useIdleTimeout } from '../../hooks/useIdleTimeout';
import { subscribeDbChange } from '../../api/store';
import { subscribeCloudSync } from '../../api/cloudSync';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { ToastContainer } from '../ui/ToastContainer';
import { OfflineIndicator } from './OfflineIndicator';
import { ErrorBoundary } from './ErrorBoundary';

const FLOATING_AI_ASSISTANT_ENABLED =
  String(
    (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_FLOATING_AI_ASSISTANT_ENABLED || ''
  ).toLowerCase() === 'true';

const LazyFloatingAiAssistant = FLOATING_AI_ASSISTANT_ENABLED
  ? lazy(() =>
      import('../ai/FloatingAiAssistant').then((m) => ({
        default: m.FloatingAiAssistant,
      }))
    )
  : null;

export function AppShell({ children }: { children: ReactNode }) {
  const location = useLocation();
  const { session, logout, refreshDemoSessionAsync } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const routeKey = `${location.pathname}:${session?.tenantId ?? ''}:${session?.branchId ?? ''}`;
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [syncRenderTick, setSyncRenderTick] = useState(0);
  const [remoteRefreshKey, setRemoteRefreshKey] = useState(0);
  const lastRemoteTickRef = useRef(0);
  const pendingRemoteRefreshRef = useRef(false);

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

  // Automatically refresh whichever HMS module is currently open when another device syncs changes
  useEffect(() => {
    const applyIfSafe = (rev: number) => {
      const hasOpenDialog = Boolean(document.querySelector('[role="dialog"]'));
      if (hasOpenDialog) {
        pendingRemoteRefreshRef.current = true;
        return;
      }
      pendingRemoteRefreshRef.current = false;
      setRemoteRefreshKey((k) => k + 1);
      pushToast({
        variant: 'info',
        title: `Synced latest changes (Rev #${rev})`,
      });
    };

    const unsub = subscribeCloudSync((syncStatus) => {
      if (syncStatus.remoteSyncTick > lastRemoteTickRef.current) {
        lastRemoteTickRef.current = syncStatus.remoteSyncTick;
        applyIfSafe(syncStatus.revision);
      }
    });

    // Apply deferred refresh once any open modal closes
    const observer = new MutationObserver(() => {
      if (pendingRemoteRefreshRef.current && !document.querySelector('[role="dialog"]')) {
        pendingRemoteRefreshRef.current = false;
        setRemoteRefreshKey((k) => k + 1);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    return () => {
      unsub();
      observer.disconnect();
    };
  }, [pushToast]);

  const handleTimeout = useCallback(() => {
    logout('Session expired after 15 minutes of inactivity');
    pushToast({
      variant: 'warning',
      title: 'Session Locked',
      message: 'Signed out automatically after 15 minutes idle.',
    });
  }, [logout, pushToast]);

  const { formatted, isWarning } = useIdleTimeout(Boolean(session), handleTimeout);

  // Live re-validation for isolated Demo Access sessions (enforces instant revocation/expiry/permission updates)
  useEffect(() => {
    if (!session?.isDemoAccess) return;
    let active = true;
    const check = () => {
      void refreshDemoSessionAsync().then((res) => {
        if (!active) return;
        if (!res.ok) {
          pushToast({
            variant: 'warning',
            title: 'Demo Access Ended',
            message: res.message,
          });
        }
      });
    };
    check();
    const timer = window.setInterval(check, 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [session?.isDemoAccess, location.pathname, refreshDemoSessionAsync, pushToast]);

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
          <ErrorBoundary resetKey={routeKey}>
            <div key={`${routeKey}:${remoteRefreshKey}`}>{children}</div>
          </ErrorBoundary>
        </main>
      </div>
      <ToastContainer />
      <OfflineIndicator />
      {LazyFloatingAiAssistant && (
        <ErrorBoundary resetKey={routeKey}>
          <Suspense fallback={null}>
            <LazyFloatingAiAssistant />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}
