/**
 * Lightweight, zero-dependency, user-scoped Stale-While-Revalidate (SWR) query cache.
 *
 * Design guarantees:
 * - User-scoped keys (`u:<userId>:...`) prevent cross-account cache leaks.
 * - L1 in-memory LRU cache (max 80 entries) provides 0ms synchronous reads on revisit.
 * - Optional L2 localStorage persistence (non-PII views only, <= 200KB/entry, max 20 keys
 *   with LRU eviction) enables instant cold-start & offline viewing without exhausting storage.
 * - Singleflight in-flight deduplication coalesces concurrent hover prefetches + mounts.
 * - Automatic invalidation on link mutations and full purge on logout / cache renewal.
 */

const MAX_MEMORY_ENTRIES = 80;
const MAX_PERSIST_ENTRIES = 20;
const STORAGE_PREFIX = 'ls_qc_v1:';
const MAX_PERSIST_BYTES = 200 * 1024; // 200KB safety cap per entry
const DEFAULT_STALE_TIME_MS = 20 * 1000; // 20s fresh window (absorbs prefetch -> click)
const DEFAULT_PERSIST_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24h offline TTL

const memoryCache = new Map();
const inflightRequests = new Map();

const isOnline = () =>
  typeof navigator === 'undefined' || navigator.onLine !== false;

const getStorage = () => {
  if (typeof globalThis === 'undefined') return null;
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
};

export const userQueryKey = (userId, scope) => {
  if (!userId || !scope) return null;
  return `u:${String(userId)}:${scope}`;
};

const touchLru = (key, entry) => {
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  }
  memoryCache.set(key, entry);
  while (memoryCache.size > MAX_MEMORY_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    memoryCache.delete(oldestKey);
  }
};

const prunePersistedQuota = (storage, incomingFullKey) => {
  try {
    const entries = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k || !k.startsWith(STORAGE_PREFIX) || k === incomingFullKey) continue;
      let updatedAt = 0;
      try {
        const parsed = JSON.parse(storage.getItem(k) || 'null');
        updatedAt = typeof parsed?.updatedAt === 'number' ? parsed.updatedAt : 0;
      } catch {
        updatedAt = 0;
      }
      entries.push({ key: k, updatedAt });
    }

    if (entries.length >= MAX_PERSIST_ENTRIES) {
      entries.sort((a, b) => a.updatedAt - b.updatedAt);
      const excess = entries.length - MAX_PERSIST_ENTRIES + 1;
      for (let i = 0; i < excess; i++) {
        storage.removeItem(entries[i].key);
      }
    }
  } catch {
    // Ignore storage enumeration errors
  }
};

const readPersisted = (key, maxAgeMs = DEFAULT_PERSIST_MAX_AGE_MS) => {
  const storage = getStorage();
  if (!storage || !key) return null;
  const fullKey = `${STORAGE_PREFIX}${key}`;
  try {
    const raw = storage.getItem(fullKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.updatedAt !== 'number' || !('data' in parsed)) {
      storage.removeItem(fullKey);
      return null;
    }
    if (Date.now() - parsed.updatedAt > maxAgeMs && isOnline()) {
      storage.removeItem(fullKey);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const writePersisted = (key, data, updatedAt) => {
  const storage = getStorage();
  if (!storage || !key) return;
  const fullKey = `${STORAGE_PREFIX}${key}`;
  try {
    const serialized = JSON.stringify({ data, updatedAt });
    if (serialized.length > MAX_PERSIST_BYTES) return;
    prunePersistedQuota(storage, fullKey);
    storage.setItem(fullKey, serialized);
  } catch {
    // Ignore quota exceeded / private browsing errors
  }
};

/**
 * Synchronously retrieve a cached entry (L1 memory first, then optional L2 localStorage).
 */
export const getCachedQuery = (key, { persist = false, maxAgeMs = DEFAULT_PERSIST_MAX_AGE_MS } = {}) => {
  if (!key) return null;
  const mem = memoryCache.get(key);
  if (mem) {
    touchLru(key, mem);
    return mem;
  }
  if (persist) {
    const disk = readPersisted(key, maxAgeMs);
    if (disk) {
      const hydrated = {
        data: disk.data,
        updatedAt: disk.updatedAt,
        stale: true, // Always revalidate disk-hydrated entries in background when online
      };
      touchLru(key, hydrated);
      return hydrated;
    }
  }
  return null;
};

/**
 * Return an active in-flight promise for `key` (e.g. started by hover prefetch)
 * so component mounts can coalesce onto it instead of firing a duplicate HTTP request.
 */
export const getInflightQuery = (key) => {
  if (!key) return null;
  return inflightRequests.get(key) || null;
};

/**
 * Store or overwrite a cached query entry.
 */
export const setCachedQuery = (key, data, { persist = false } = {}) => {
  if (!key) return;
  const updatedAt = Date.now();
  const entry = { data, updatedAt, stale: false };
  touchLru(key, entry);
  if (persist) {
    writePersisted(key, data, updatedAt);
  }
};

/**
 * Optimistically update a cached query entry if present.
 * Returns the previous data snapshot for rollback on failure.
 */
export const mutateCachedQuery = (key, updater, { persist = false } = {}) => {
  if (!key) return undefined;
  const existing = getCachedQuery(key, { persist });
  const prevData = existing?.data;
  const nextData = typeof updater === 'function' ? updater(prevData) : updater;
  if (nextData !== undefined) {
    setCachedQuery(key, nextData, { persist });
  }
  return prevData;
};

/**
 * Mark matching cache entries stale (keeps data for smooth SWR display while forcing
 * background revalidation on next read/focus).
 */
export const invalidateQueryPrefix = (prefix, { removePersisted = false } = {}) => {
  if (!prefix) return;
  for (const [key, entry] of memoryCache.entries()) {
    if (key.includes(prefix)) {
      entry.stale = true;
      entry.updatedAt = 0;
    }
  }
  if (removePersisted) {
    const storage = getStorage();
    if (!storage) return;
    try {
      const toRemove = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith(STORAGE_PREFIX) && k.includes(prefix)) {
          toRemove.push(k);
        }
      }
      toRemove.forEach((k) => storage.removeItem(k));
    } catch {
      // Ignore storage errors
    }
  }
};

/**
 * Fetch a query with singleflight deduplication & staleTime short-circuiting.
 */
export const fetchCachedQuery = async (
  key,
  fetcher,
  { staleTime = DEFAULT_STALE_TIME_MS, force = false, persist = false } = {}
) => {
  if (!key) return fetcher();

  if (!force) {
    const existing = getCachedQuery(key, { persist });
    if (existing && !existing.stale && Date.now() - existing.updatedAt < staleTime) {
      return existing.data;
    }
  }

  const inflight = inflightRequests.get(key);
  if (inflight && !force) {
    return inflight;
  }

  const promise = Promise.resolve()
    .then(() => fetcher())
    .then((data) => {
      setCachedQuery(key, data, { persist });
      return data;
    })
    .finally(() => {
      if (inflightRequests.get(key) === promise) {
        inflightRequests.delete(key);
      }
    });

  inflightRequests.set(key, promise);
  return promise;
};

/**
 * Purge all in-memory and persisted query caches (call on logout & force cache renew).
 */
export const clearQueryCache = () => {
  memoryCache.clear();
  inflightRequests.clear();
  const storage = getStorage();
  if (!storage) return;
  try {
    const keysToRemove = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => storage.removeItem(k));
  } catch {
    // Ignore storage errors
  }
};

/**
 * Soft-refresh event coordination for Pull-to-Refresh.
 * Mounted pages register a refresh handler; PullToRefresh awaits all active handlers
 * so the spinner finishes smoothly once fresh data lands (no full-page teardown).
 */
const softRefreshHandlers = new Set();

export const registerSoftRefreshHandler = (handler) => {
  if (typeof handler !== 'function') return () => {};
  softRefreshHandlers.add(handler);
  return () => {
    softRefreshHandlers.delete(handler);
  };
};

export const triggerSoftRefresh = async () => {
  for (const entry of memoryCache.values()) {
    entry.stale = true;
  }

  if (softRefreshHandlers.size === 0) {
    return false;
  }

  const tasks = Array.from(softRefreshHandlers).map((fn) =>
    Promise.resolve()
      .then(() => fn())
      .catch(() => {})
  );
  await Promise.all(tasks);
  return true;
};

// Automatically mark link-related caches stale when global link mutation events fire
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const invalidateLinkCaches = () => {
    invalidateQueryPrefix(':overview-stats');
    invalidateQueryPrefix(':links:');
  };
  window.addEventListener('link:created', invalidateLinkCaches);
  window.addEventListener('link:updated', invalidateLinkCaches);
  window.addEventListener('link:deleted', invalidateLinkCaches);
  window.addEventListener('auth:logout', clearQueryCache);
}
