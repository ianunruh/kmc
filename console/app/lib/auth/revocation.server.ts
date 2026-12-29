// The bundled React Router handler and the TS WebSocket server load separate
// copies of this module in one process. Share only fingerprints and callbacks.
type Registry = {
  closed: Map<string, number>;
  listeners: Map<string, Set<() => void>>;
};
const shared = globalThis as typeof globalThis & { kmcRevocations?: Registry };
const registry = (shared.kmcRevocations ??= { closed: new Map(), listeners: new Map() });

export function revoked(binding: string) {
  return (registry.closed.get(binding) ?? 0) > Date.now();
}

export function onLogout(binding: string, close: () => void) {
  const listeners = registry.listeners.get(binding) ?? new Set();
  registry.listeners.set(binding, listeners);
  listeners.add(close);
  return () => {
    listeners.delete(close);
    if (!listeners.size) registry.listeners.delete(binding);
  };
}

export function revoke(binding: string, exp: number) {
  for (const [key, until] of registry.closed) {
    if (until <= Date.now()) registry.closed.delete(key);
  }
  registry.closed.set(binding, exp * 1000);
  for (const close of registry.listeners.get(binding) ?? []) close();
}
