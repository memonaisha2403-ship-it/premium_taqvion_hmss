import { useEffect, useRef, useState } from 'react';

const IDLE_TIMEOUT_SECONDS = 15 * 60; // 15 minutes

export function useIdleTimeout(enabled: boolean, onTimeout: () => void) {
  const [remainingSeconds, setRemainingSeconds] = useState(IDLE_TIMEOUT_SECONDS);
  const lastActivityRef = useRef<number>(Date.now());
  const timedOutRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    lastActivityRef.current = Date.now();
    timedOutRef.current = false;
    setRemainingSeconds(IDLE_TIMEOUT_SECONDS);

    const markActivity = () => {
      lastActivityRef.current = Date.now();
      timedOutRef.current = false;
    };

    const events = ['mousemove', 'keydown', 'mousedown', 'touchstart', 'scroll'] as const;
    events.forEach((ev) => window.addEventListener(ev, markActivity, { passive: true }));

    const timer = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - lastActivityRef.current) / 1000);
      const rem = Math.max(0, IDLE_TIMEOUT_SECONDS - elapsed);
      setRemainingSeconds(rem);
      if (rem === 0 && !timedOutRef.current) {
        timedOutRef.current = true;
        onTimeout();
      }
    }, 1000);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, markActivity));
      window.clearInterval(timer);
    };
  }, [enabled, onTimeout]);

  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  const formatted = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

  return { remainingSeconds, formatted, isWarning: remainingSeconds <= 60 && remainingSeconds > 0 };
}
