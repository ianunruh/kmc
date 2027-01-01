import { useLocalStorage } from "@mantine/hooks";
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
import {
  useFetchers,
  useLocation,
  useMatches,
  useNavigation,
  useRevalidator,
} from "react-router";
import { measurePageRefresh } from "~/performance/page-performance";
import { useSignInPending } from "./auth/sign-in";

type RefreshContextValue = {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
  /** Zero on pages without automatic refresh. */
  intervalSec: number;
  register: (seconds: number) => () => void;
  isRefreshing: boolean;
  lastRefreshedAt: number | null;
  refreshNow: () => void;
};

const RefreshContext = createContext<RefreshContextValue | null>(null);
type RefreshRequest = { seconds: number };

// Resource lists and detail tabs follow the route IDs in routes.ts. Match IDs
// instead of paths so a resource named "edit" or "terminal" still refreshes.
function defaultInterval(matches: { id: string }[]) {
  const page = matches.at(-1)?.id;
  if (!page) return null;
  if (
    page === "routes/home" ||
    page === "routes/dashboard" ||
    page === "routes/fleet" ||
    page === "routes/topology._index"
  )
    return 30;
  if (page.endsWith("._index")) return 10;
  if (matches.at(-2)?.id.endsWith("-tabs") && !/\.(access|yaml|recovery)$/.test(page)) {
    return 10;
  }
  return null;
}

// Use one clock at the shortest requested interval. Zero suspends refresh
// on errors even if a parent view is still requesting updates.
export function pageRefreshSeconds(
  matches: { id: string }[],
  requests: RefreshRequest[] = [],
) {
  let interval = defaultInterval(matches);
  for (const { seconds } of requests) {
    interval = interval === null ? seconds : Math.min(interval, seconds);
  }
  return interval ?? 0;
}

export function RefreshProvider({ children }: { children: ReactNode }) {
  const { revalidate, state } = useRevalidator();
  const { key } = useLocation();
  const matches = useMatches();
  const navigating = useNavigation().state !== "idle";
  const fetching = useFetchers().some((fetcher) => fetcher.state !== "idle");
  const signingIn = useSignInPending();
  const [preference, setEnabled] = useLocalStorage({
    key: "kmc.auto-refresh",
    defaultValue: true,
    deserialize: (value) => value !== "false",
  });
  const enabled = preference && !signingIn;
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const prevState = useRef(state);

  const [requests, setRequests] = useState<RefreshRequest[]>([]);
  const register = useCallback((seconds: number) => {
    const request = { seconds };
    setRequests((current) => [...current, request]);
    return () => setRequests((current) => current.filter((r) => r !== request));
  }, []);
  const intervalSec = signingIn ? 0 : pageRefreshSeconds(matches, requests);

  useEffect(() => {
    if (prevState.current !== "idle" && state === "idle") {
      setLastRefreshedAt(Date.now());
    }
    prevState.current = state;
  }, [state]);

  const refreshNow = useCallback(() => {
    if (state === "idle") void measurePageRefresh(revalidate);
  }, [revalidate, state]);

  // One clock for the current page. Let navigation, fetchers and manual
  // refreshes finish before starting a new interval.
  useEffect(() => {
    if (!enabled || !intervalSec || navigating || fetching || state !== "idle") return;
    let due = false;
    function refreshIfDue() {
      if (!due || document.hidden || !navigator.onLine) return;
      due = false;
      refreshNow();
    }
    const timer = window.setInterval(() => {
      due = true;
      refreshIfDue();
    }, intervalSec * 1000);
    document.addEventListener("visibilitychange", refreshIfDue);
    window.addEventListener("online", refreshIfDue);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIfDue);
      window.removeEventListener("online", refreshIfDue);
    };
  }, [key, enabled, intervalSec, navigating, fetching, state, refreshNow]);

  const value = useMemo<RefreshContextValue>(
    () => ({
      enabled,
      setEnabled,
      intervalSec,
      register,
      isRefreshing: state !== "idle",
      lastRefreshedAt,
      refreshNow,
    }),
    [enabled, setEnabled, intervalSec, register, state, lastRefreshedAt, refreshNow],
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

/** Request a page refresh while work is in progress, or zero to suspend it. */
export function useActivityRefresh(seconds: number | null) {
  const { register } = useRefresh();
  useEffect(() => {
    if (seconds !== null) return register(seconds);
  }, [register, seconds]);
}
