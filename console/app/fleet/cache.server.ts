// Bound both the lifetime and number of entries. Never share a pending read
// across Kubernetes identities. Rejected jobs are immediately retryable.
export function cache<T>(limit: number) {
  const entries = new Map<
    string,
    { identity: string; until: number; value: Promise<T> }
  >();
  function lookup(
    parts: [identity: string, ...fields: (string | number)[]],
    ttl: (result: T) => number,
    load: () => Promise<T>,
  ) {
    const key = JSON.stringify(parts);
    const now = Date.now();
    const hit = entries.get(key);
    if (hit && hit.until > now)
      return { value: hit.value, cached: true, ready: hit.until !== Infinity };
    for (const [id, entry] of entries) if (entry.until <= now) entries.delete(id);
    if (entries.size >= limit) entries.delete(entries.keys().next().value!);
    const entry = { identity: parts[0], until: Infinity, value: load() };
    entries.set(key, entry);
    void entry.value.then(
      (result) => {
        const duration = ttl(result);
        entry.until = Date.now() + duration;
        if (!duration && entries.get(key) === entry) entries.delete(key);
      },
      () => {
        if (entries.get(key) === entry) entries.delete(key);
      },
    );
    return { value: entry.value, cached: false, ready: false };
  }
  lookup.invalidate = (identity: string) => {
    for (const [key, entry] of entries)
      if (entry.identity === identity) entries.delete(key);
  };
  return lookup;
}
