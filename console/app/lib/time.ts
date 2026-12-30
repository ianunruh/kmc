import { parseCookie, stringifySetCookie } from "cookie";

export const timeZoneCookieName = "kmc_timezone";
const defaultTimeZone = "UTC";

const commonZones = new Map([
  [defaultTimeZone, "UTC"],
  ["America/Los_Angeles", "Pacific Time"],
  ["America/Denver", "Mountain Time"],
  ["America/Phoenix", "Arizona"],
  ["America/Chicago", "Central Time"],
  ["America/New_York", "Eastern Time"],
  ["Europe/London", "London"],
  ["Europe/Berlin", "Central European Time"],
  ["Europe/Helsinki", "Eastern European Time"],
  ["Asia/Kolkata", "India Standard Time"],
  ["Asia/Singapore", "Singapore"],
  ["Asia/Tokyo", "Tokyo"],
  ["Australia/Sydney", "Sydney"],
]);

function normalizeTimeZone(zone?: string) {
  if (!zone) return defaultTimeZone;
  try {
    // Browsers can report zones outside the common list, including older aliases.
    const name = new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions()
      .timeZone;
    return name === "Asia/Calcutta" ? "Asia/Kolkata" : name;
  } catch {
    return defaultTimeZone;
  }
}

export function timeZoneOptions(browser: string, selected: string) {
  const local = normalizeTimeZone(browser);
  const zones = new Set([defaultTimeZone, local, ...commonZones.keys(), selected]);
  return Array.from(zones, (value) => ({
    value,
    label: commonZones.get(value) ?? value.replaceAll("_", " "),
    browser: value === local,
  }));
}

export function readTimeZone(cookieHeader: string | null) {
  return normalizeTimeZone(parseCookie(cookieHeader ?? "")[timeZoneCookieName]);
}

// A separate browser-session cookie also works with kubeconfig and edge SSO.
export function timeZoneCookie(timeZone: string, secure: boolean) {
  return stringifySetCookie({
    name: timeZoneCookieName,
    value: timeZone,
    path: "/",
    sameSite: "lax",
    secure,
  });
}

const clock = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;

export function clockFormat(timeZone: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone, ...clock });
}

export function createTimeFormats(timeZone: string) {
  const day = { month: "short", day: "numeric" } as const;
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { timeZone, ...options });
  return {
    date: format(day),
    clock: clockFormat(timeZone),
    sample: format({ ...day, ...clock, timeZoneName: "short" }),
    absolute: format({
      ...day,
      year: "numeric",
      ...clock,
      second: "2-digit",
      timeZoneName: "short",
    }),
  };
}

/** Kubernetes timestamps may arrive as ISO strings or Dates. Numbers are epoch ms. */
export function parseTimestamp(value: string | Date | number | null | undefined) {
  if (value == null || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function elapsed(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 365) return `${days}d`;
  return `${Math.floor(days / 365)}y`;
}

/** Age columns use compact elapsed units. Other readings include the direction. */
export function formatRelativeTime(time: number, now: number, age = false) {
  const seconds = Math.floor(Math.abs(now - time) / 1000);
  if (seconds === 0) return "now";
  const duration = elapsed(seconds);
  if (time > now) return `in ${duration}`;
  return age ? duration : `${duration} ago`;
}
