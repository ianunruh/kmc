import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRevalidator } from "react-router";
import { measurePageRefresh } from "~/performance/page-performance";

const STORAGE_KEY = "kmc.auto-refresh";
export const AUTO_REFRESH_INTERVAL_SEC = 10;

type RefreshContextValue = {
  /** Auto-refresh enabled (persisted in localStorage). */
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
  /** Seconds until the next automatic revalidate (when enabled). */
  secondsLeft: number;
  intervalSec: number;
  /** True while React Router is revalidating loaders. */
  isRefreshing: boolean;
  /** Epoch ms of last completed revalidation, if any. */
  lastRefreshedAt: number | null;
  /** Trigger an immediate revalidation and reset the countdown. */
  refreshNow: () => void;
};

const RefreshContext = createContext<RefreshContextValue | null>(null);

function readStoredEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function RefreshProvider({ children }: { children: ReactNode }) {
  const revalidator = useRevalidator();
  const revalidatorRef = useRef(revalidator);

  // Default off; hydrate preference from localStorage on the client.
  const [enabled, setEnabledState] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(AUTO_REFRESH_INTERVAL_SEC);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const prevState = useRef(revalidator.state);

  useEffect(() => {
    revalidatorRef.current = revalidator;
  }, [revalidator]);

  useEffect(() => {
    // Client-only: reading localStorage during render would mismatch SSR HTML.
    // oxlint-disable-next-line react/set-state-in-effect -- hydrate preference after mount
    setEnabledState(readStoredEnabled());
    setHydrated(true);
  }, []);

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? "true" : "false");
    } catch {
      // ignore quota / private mode
    }
    if (next) {
      setSecondsLeft(AUTO_REFRESH_INTERVAL_SEC);
    }
  }, []);

  // Mark last refresh when a revalidation finishes.
  useEffect(() => {
    if (prevState.current !== "idle" && revalidator.state === "idle") {
      setLastRefreshedAt(Date.now());
    }
    prevState.current = revalidator.state;
  }, [revalidator.state]);

  // Global auto-refresh clock (single owner for the whole app).
  useEffect(() => {
    if (!hydrated || !enabled) return;

    // oxlint-disable-next-line react/set-state-in-effect -- reset countdown when auto-refresh is (re)enabled
    setSecondsLeft(AUTO_REFRESH_INTERVAL_SEC);
    const id = window.setInterval(() => {
      const rv = revalidatorRef.current;
      if (rv.state !== "idle") return;

      setSecondsLeft((left) => {
        if (left <= 1) {
          void measurePageRefresh(rv.revalidate);
          return AUTO_REFRESH_INTERVAL_SEC;
        }
        return left - 1;
      });
    }, 1000);

    return () => window.clearInterval(id);
  }, [enabled, hydrated]);

  const refreshNow = useCallback(() => {
    const rv = revalidatorRef.current;
    if (rv.state === "idle") {
      void measurePageRefresh(rv.revalidate);
    }
    setSecondsLeft(AUTO_REFRESH_INTERVAL_SEC);
  }, []);

  const value = useMemo<RefreshContextValue>(
    () => ({
      enabled: hydrated ? enabled : false,
      setEnabled,
      secondsLeft: enabled ? secondsLeft : AUTO_REFRESH_INTERVAL_SEC,
      intervalSec: AUTO_REFRESH_INTERVAL_SEC,
      isRefreshing: revalidator.state !== "idle",
      lastRefreshedAt,
      refreshNow,
    }),
    [
      hydrated,
      enabled,
      setEnabled,
      secondsLeft,
      revalidator.state,
      lastRefreshedAt,
      refreshNow,
    ],
  );

  return <RefreshContext.Provider value={value}>{children}</RefreshContext.Provider>;
}

export function useRefresh(): RefreshContextValue {
  const ctx = useContext(RefreshContext);
  if (!ctx) {
    throw new Error("useRefresh must be used within RefreshProvider");
  }
  return ctx;
}
