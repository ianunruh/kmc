import {
  createContext,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createTimeFormats, timeZoneCookie } from "./time";

type TimeZoneContextValue = {
  timeZone: string;
  setTimeZone: (zone: string) => void;
  formats: ReturnType<typeof createTimeFormats>;
  initialNow: number;
};

const TimeZoneContext = createContext<TimeZoneContextValue | null>(null);

export function TimeZoneProvider({
  initialTimeZone,
  initialNow,
  children,
}: {
  initialTimeZone: string;
  initialNow: number;
  children: ReactNode;
}) {
  const [timeZone, selectZone] = useState(initialTimeZone);
  const formats = useMemo(() => createTimeFormats(timeZone), [timeZone]);
  const value = useMemo(
    () => ({
      timeZone,
      formats,
      initialNow,
      setTimeZone(zone: string) {
        selectZone(zone);
        try {
          document.cookie = timeZoneCookie(zone, location.protocol === "https:");
        } catch {
          // Keep the selection for this page when the browser blocks cookies.
        }
      },
    }),
    [timeZone, formats, initialNow],
  );
  return <TimeZoneContext.Provider value={value}>{children}</TimeZoneContext.Provider>;
}

export function useTimeZone() {
  const value = useContext(TimeZoneContext);
  if (!value) throw new Error("useTimeZone must be used within TimeZoneProvider");
  return value;
}

// One clock for all rows, independent of data refresh. Only changed labels rerender.
const listeners = new Set<() => void>();
let timer: number;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    timer = window.setInterval(() => listeners.forEach((notify) => notify()), 1000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.clearInterval(timer);
  };
}

export function useClock<T extends string | number>(select: (now: number) => T): T {
  const { initialNow } = useTimeZone();
  return useSyncExternalStore(
    subscribe,
    () => select(Date.now()),
    () => select(initialNow),
  );
}
