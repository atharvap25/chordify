import { useCallback, useEffect, useRef, useState } from 'react';

export function useWakeLock() {
  const supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentinelRef = useRef<WakeLockSentinel | null>(null);
  const wantRef = useRef(false);
  const aliveRef = useRef(true);

  const acquire = useCallback(async () => {
    if (!('wakeLock' in navigator)) {
      setError('Screen wake lock is not available in this browser.');
      return;
    }
    wantRef.current = true;
    setError(null);
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      if (!aliveRef.current || !wantRef.current) {
        void sentinel.release().catch(() => undefined);
        return;
      }
      sentinelRef.current = sentinel;
      setActive(true);
      sentinel.addEventListener('release', () => {
        if (sentinelRef.current === sentinel) sentinelRef.current = null;
        if (aliveRef.current) setActive(false);
      });
    } catch {
      setActive(false);
      setError('Could not keep the screen awake. Tap the page, then try again.');
    }
  }, []);

  const release = useCallback(async () => {
    wantRef.current = false;
    setError(null);
    const sentinel = sentinelRef.current;
    sentinelRef.current = null;
    setActive(false);
    try {
      await sentinel?.release();
    } catch {
      // The browser may already have released the lock.
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    const onVisible = () => {
      if (!aliveRef.current) return;
      if (document.visibilityState === 'visible' && wantRef.current) void acquire();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      aliveRef.current = false;
      document.removeEventListener('visibilitychange', onVisible);
      wantRef.current = false;
      const sentinel = sentinelRef.current;
      sentinelRef.current = null;
      void sentinel?.release().catch(() => undefined);
    };
  }, [acquire]);

  const toggle = useCallback(() => {
    if (wantRef.current) void release();
    else void acquire();
  }, [acquire, release]);

  return { active, supported, error, toggle };
}
