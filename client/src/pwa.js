import { registerSW } from 'virtual:pwa-register';

const APP_BUILD_ID = typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev';
const APP_BUILT_AT = typeof __APP_BUILT_AT__ !== 'undefined' ? __APP_BUILT_AT__ : null;
const UPDATE_CHECK_THROTTLE_MS = 15 * 1000;
const PERIODIC_UPDATE_INTERVAL_MS = 60 * 1000;
const EPOCH_CHECK_THROTTLE_MS = 5 * 60 * 1000;
const BUILD_META_TIMEOUT_MS = 5000;
const CLIENT_CACHE_EPOCH_KEY = 'ls_client_cache_epoch';

let updateSWFn = null;
let swRegistration = null;
let isRegistered = false;
let listenersAttached = false;
let lastUpdateCheckAt = 0;
let lastEpochCheckAt = 0;
let inflightCheckPromise = null;
let silentBuildMigrationInFlight = false;
let forceRenewTriggered = false;

const watchedWorkers = new WeakSet();

// Live update state shared with UI: 'idle' | 'downloading' | 'ready'
let updateState = {
  status: 'idle',
  remoteBuildId: null,
  remoteVersion: null,
};

export const isBetaOrStagingHost = () => {
  if (typeof window === 'undefined') return false;
  const h = window.location.hostname.toLowerCase();
  return (
    import.meta.env.DEV ||
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '[::1]' ||
    Boolean(h.match(/^192\.168\.\d{1,3}\.\d{1,3}$/)) ||
    Boolean(h.match(/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/)) ||
    Boolean(h.match(/^172\.(1[6-9]|2[0-9]|3[01])\.\d{1,3}\.\d{1,3}$/)) ||
    h === 'beta.lksnp.qzz.io' ||
    h === 'api-beta.lksnp.qzz.io' ||
    (h.endsWith('.lksnp.qzz.io') && (h.startsWith('beta.') || h.startsWith('api-beta.'))) ||
    (h.endsWith('.pages.dev') && (h.includes('beta') || h.includes('staging')))
  );
};

export const getBuildInfo = () => {
  const parts = String(APP_BUILD_ID).split('-');
  const shortHash = parts.length > 1 ? parts[parts.length - 1] : APP_BUILD_ID;
  return {
    buildId: APP_BUILD_ID,
    shortHash,
    builtAt: APP_BUILT_AT,
    isStandalone: isStandalonePWA(),
  };
};

export const isStandalonePWA = () => {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches ||
    window.navigator.standalone === true ||
    document.referrer.includes('android-app://')
  );
};

export const getPWAUpdateState = () => ({ ...updateState });

export const hasPendingPWAUpdate = () => updateState.status !== 'idle';

const emitUpdateState = (patch) => {
  const prevStatus = updateState.status;
  const nextStatus = patch.status ?? prevStatus;

  // Never downgrade a 'ready' state back to 'downloading' for the same remote build
  if (
    prevStatus === 'ready' &&
    nextStatus === 'downloading' &&
    (!patch.remoteBuildId || patch.remoteBuildId === updateState.remoteBuildId)
  ) {
    return;
  }

  updateState = {
    ...updateState,
    ...patch,
    status: nextStatus,
  };

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pwa-update-state', { detail: { ...updateState } }));
    if (nextStatus !== 'idle') {
      window.dispatchEvent(new CustomEvent('pwa-need-refresh', { detail: { ...updateState } }));
    }
  }
};

/**
 * Garbage-collect stale versioned runtime caches (`static-assets-*`) from previous builds
 * once the new build has booted cleanly, keeping iOS/browser storage lean without ever
 * breaking lazy chunks on an already-open tab before reload.
 */
const scheduleStaleCachePrune = () => {
  if (typeof window === 'undefined' || !('caches' in window) || APP_BUILD_ID === 'dev') return;

  const runPrune = async () => {
    const activeCacheName = `static-assets-${APP_BUILD_ID}`;
    try {
      const keys = await caches.keys();
      const staleKeys = keys.filter(
        (key) =>
          key === 'static-assets' ||
          (key.startsWith('static-assets-') && key !== activeCacheName)
      );
      if (staleKeys.length > 0) {
        await Promise.all(staleKeys.map((key) => caches.delete(key)));
      }
    } catch {
      // Ignore storage errors (e.g. private browsing)
    }
  };

  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => {
      void runPrune();
    }, { timeout: 4000 });
  } else {
    setTimeout(() => {
      void runPrune();
    }, 2500);
  }
};

/**
 * Track an installing SW as it downloads & precaches the new build in the background.
 * As soon as it activates (skipWaiting:true), transition UI state to 'ready' for 0-delay reload.
 */
const watchWorkerLifecycle = (worker, { silent = false } = {}) => {
  if (!worker || watchedWorkers.has(worker)) return;
  watchedWorkers.add(worker);

  // Capture BEFORE activation: clients.claim() sets navigator.serviceWorker.controller
  // during activate, so checking inside statechange would falsely trigger on first-ever visits.
  const hadController = Boolean(navigator.serviceWorker?.controller);
  if (!hadController || silent) return;

  if (worker.state === 'activated') {
    emitUpdateState({ status: 'ready' });
    return;
  }

  emitUpdateState({ status: 'downloading' });

  worker.addEventListener('statechange', () => {
    if (worker.state === 'activated') {
      emitUpdateState({ status: 'ready' });
    } else if (worker.state === 'redundant' && updateState.remoteBuildId) {
      // Build-meta confirmed a new build even if SW install was superseded
      emitUpdateState({ status: 'ready' });
    }
  });
};

/**
 * Register the Service Worker with a build-scoped query string (`/sw.js?b=<buildId>`)
 * and `updateViaCache: 'none'`. This bypasses any CDN/Cloudflare edge cache on bare `/sw.js`
 * and guarantees the browser immediately installs the exact SW matching `buildId`.
 */
const registerBuildScopedSW = async (buildId) => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  const swUrl =
    buildId && buildId !== 'dev'
      ? `/sw.js?b=${encodeURIComponent(buildId)}`
      : '/sw.js';

  const reg = await navigator.serviceWorker.register(swUrl, {
    scope: '/',
    updateViaCache: 'none',
  });
  swRegistration = reg;
  return reg;
};

const getPublicConfigUrl = () => {
  if (import.meta.env.PROD) return '/api/url/public-config';
  const apiUrl = import.meta.env.VITE_API_URL;
  return apiUrl ? `${apiUrl}/url/public-config` : 'http://localhost:5000/api/url/public-config';
};

/**
 * Check the admin-controlled `clientCacheEpoch` from `/api/url/public-config`.
 * If an admin triggered "Force Renew All Clients" (serverEpoch > localEpoch),
 * atomically record the new epoch first (preventing any loop) and wipe SW + Cache Storage.
 */
const checkRemoteCacheEpoch = async (force = false) => {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || !navigator.onLine) return false;
  if (forceRenewTriggered) return true;

  const now = Date.now();
  if (!force && now - lastEpochCheckAt < EPOCH_CHECK_THROTTLE_MS) return false;
  lastEpochCheckAt = now;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BUILD_META_TIMEOUT_MS);

  try {
    const res = await fetch(getPublicConfigUrl(), {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!res.ok) return false;

    const data = await res.json();
    const serverEpoch = Number(data?.clientCacheEpoch);
    if (!Number.isFinite(serverEpoch) || serverEpoch < 1) return false;

    let localEpoch = 0;
    try {
      localEpoch = Number(localStorage.getItem(CLIENT_CACHE_EPOCH_KEY)) || 0;
    } catch {
      return false;
    }

    if (!localEpoch) {
      // First visit on this device — seed epoch without forcing a reload
      try {
        localStorage.setItem(CLIENT_CACHE_EPOCH_KEY, String(serverEpoch));
      } catch {
        // Ignore storage errors
      }
      return false;
    }

    if (serverEpoch > localEpoch) {
      // Only trigger forced reload if persisting the new epoch succeeds (prevents reload loops in restricted storage)
      try {
        localStorage.setItem(CLIENT_CACHE_EPOCH_KEY, String(serverEpoch));
      } catch {
        return false;
      }
      forceRenewTriggered = true;
      console.log(`[PWA] Remote cache renewal epoch #${serverEpoch} detected — renewing caches`);
      await forceClearCacheAndRenew();
      return true;
    }

    return false;
  } catch {
    clearTimeout(timeoutId);
    return false;
  }
};

/**
 * Lightweight edge build-id check (~80 bytes static JSON on Cloudflare Pages, 0 Worker/API calls).
 * Compares live `/build-meta.json` buildId against compiled `__APP_BUILD_ID__` for instant,
 * deterministic update detection with zero false positives or loops.
 */
const fetchRemoteBuildMeta = async () => {
  if (!import.meta.env.PROD || APP_BUILD_ID === 'dev') return null;
  if (typeof navigator === 'undefined' || !navigator.onLine) return null;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BUILD_META_TIMEOUT_MS);

  try {
    const res = await fetch(`/build-meta.json?_=${Date.now()}`, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!res.ok) return null;

    const data = await res.json();
    if (!data?.buildId || typeof data.buildId !== 'string') return null;
    return data;
  } catch {
    clearTimeout(timeoutId);
    return null;
  }
};

/**
 * Check for a freshly deployed build and pull/precache it in the background immediately.
 */
export const checkForPWAUpdate = (force = false) => {
  if (typeof navigator === 'undefined' || !navigator.onLine) return Promise.resolve();

  const now = Date.now();
  if (!force && now - lastUpdateCheckAt < UPDATE_CHECK_THROTTLE_MS) {
    return inflightCheckPromise || Promise.resolve();
  }
  if (inflightCheckPromise) return inflightCheckPromise;

  lastUpdateCheckAt = now;

  inflightCheckPromise = (async () => {
    try {
      // 1. Check if admin triggered a global remote cache renewal epoch
      const renewed = await checkRemoteCacheEpoch(force);
      if (renewed) return;

      // 2. Check live edge /build-meta.json against compiled __APP_BUILD_ID__
      const meta = await fetchRemoteBuildMeta();

      if (meta && meta.buildId !== APP_BUILD_ID) {
        // Fresh deployment confirmed on edge — show update pill immediately & pull build-scoped SW
        emitUpdateState({
          status: 'serviceWorker' in navigator ? 'downloading' : 'ready',
          remoteBuildId: meta.buildId,
          remoteVersion: meta.version || null,
        });

        if ('serviceWorker' in navigator) {
          let reg = null;
          try {
            // Register `/sw.js?b=<newBuildId>` so Cloudflare's edge cache on bare `/sw.js` is bypassed
            reg = await registerBuildScopedSW(meta.buildId);
          } catch {
            // Fallback to existing registration update if register fails
            if (swRegistration) {
              try {
                await swRegistration.update();
                reg = swRegistration;
              } catch {
                reg = null;
              }
            }
          }

          if (!reg) {
            // Network blip while pulling sw.js — revert to idle so next check retries cleanly
            updateState = { status: 'idle', remoteBuildId: null, remoteVersion: null };
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('pwa-update-state', { detail: { ...updateState } }));
            }
            return;
          }

          if (reg.installing) {
            watchWorkerLifecycle(reg.installing);
          } else if (reg.waiting) {
            watchWorkerLifecycle(reg.waiting);
            emitUpdateState({ status: 'ready' });
          } else {
            // New SW already finished installing & activating in the background
            emitUpdateState({ status: 'ready' });
          }
        }
        return;
      }

      // 3. Hard-refresh recovery: if the user hard-reloaded into the latest build (`meta.buildId === APP_BUILD_ID`),
      // but the active SW is STILL an older/bare `/sw.js` without `?b=<APP_BUILD_ID>`, silently upgrade the SW
      // so the next normal reload never reverts back to an older precached index.html!
      if (
        import.meta.env.PROD &&
        APP_BUILD_ID !== 'dev' &&
        swRegistration &&
        !silentBuildMigrationInFlight
      ) {
        const expectedQuery = `b=${encodeURIComponent(APP_BUILD_ID)}`;
        const activeUrl = swRegistration.active?.scriptURL || '';
        const installingUrl = swRegistration.installing?.scriptURL || '';
        if (!activeUrl.includes(expectedQuery) && !installingUrl.includes(expectedQuery)) {
          silentBuildMigrationInFlight = true;
          try {
            const migratedReg = await registerBuildScopedSW(APP_BUILD_ID);
            if (migratedReg?.installing) {
              watchWorkerLifecycle(migratedReg.installing, { silent: true });
            }
          } catch {
            // Ignore transient errors
          } finally {
            silentBuildMigrationInFlight = false;
          }
          return;
        }
      }

      // If buildId matches and SW is already on this build, only force update check on explicit startup/online
      if (force && swRegistration) {
        await swRegistration.update().catch(() => {});
      }
    } finally {
      inflightCheckPromise = null;
    }
  })();

  return inflightCheckPromise;
};

/**
 * Initialize and register Service Worker immediately on app startup.
 * Guarantees instant offline readiness, background update pre-caching, and clean cache pruning.
 */
export const initPWA = () => {
  if (typeof window === 'undefined' || isRegistered) return;
  isRegistered = true;

  // Clean up one-shot cache-busting query param from forceClearCacheAndRenew()
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('_renew')) {
      url.searchParams.delete('_renew');
      const clean = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(window.history.state, document.title, clean);
    }
  } catch {
    // Ignore history API errors
  }

  // Prune orphaned hashed asset caches from previous builds during idle time
  scheduleStaleCachePrune();

  const attachLifecycleListeners = () => {
    if (listenersAttached) return;
    listenersAttached = true;

    const onResume = () => {
      if (document.visibilityState === 'visible') {
        void checkForPWAUpdate();
      }
    };

    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('pageshow', () => void checkForPWAUpdate());
    window.addEventListener('focus', () => void checkForPWAUpdate());
    window.addEventListener('online', () => void checkForPWAUpdate(true));

    // Lightweight 60s edge check while tab/PWA is visible and online
    setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void checkForPWAUpdate();
      }
    }, PERIODIC_UPDATE_INTERVAL_MS);
  };

  if (!('serviceWorker' in navigator)) {
    attachLifecycleListeners();
    void checkForPWAUpdate(true);
    return;
  }

  try {
    updateSWFn = registerSW({
      immediate: true,
      onNeedReload() {
        // Ignore silent build-scoped SW migration when the newly activated SW matches the
        // currently running APP_BUILD_ID (e.g. after a hard refresh replacing bare /sw.js)
        const expectedQuery =
          APP_BUILD_ID !== 'dev' ? `b=${encodeURIComponent(APP_BUILD_ID)}` : null;
        if (
          silentBuildMigrationInFlight ||
          (expectedQuery && swRegistration?.active?.scriptURL?.includes(expectedQuery))
        ) {
          return;
        }
        // Fired by vite-plugin-pwa (autoUpdate mode) once the newly deployed SW has
        // finished precaching & activating — next reload is instant from local cache.
        console.log('[PWA] New service worker activated and precached — ready for instant reload');
        emitUpdateState({ status: 'ready' });
      },
      onOfflineReady() {
        console.log('[PWA] App precache complete - ready for offline usage');
        window.dispatchEvent(new CustomEvent('pwa-offline-ready'));
      },
      onRegisteredSW(swScriptUrl, registration) {
        if (!registration) return;
        swRegistration = registration;

        // Track any background SW download the moment Workbox/browser detects a changed sw.js
        registration.addEventListener('updatefound', () => {
          if (registration.installing) {
            watchWorkerLifecycle(registration.installing, { silent: silentBuildMigrationInFlight });
          }
        });

        attachLifecycleListeners();
        void checkForPWAUpdate(true);
      },
      onRegisterError(err) {
        console.warn('[PWA] Service worker registration failed:', err);
        attachLifecycleListeners();
      },
    });
  } catch (err) {
    console.warn('[PWA] registerSW error:', err);
    attachLifecycleListeners();
  }
};

/**
 * Wait for any in-progress SW precache/install (or legacy waiting worker) to finish activating,
 * then reload straight into the locally cached new frontend with 0 network delay.
 */
export const updateAppServiceWorker = async (reloadPage = true) => {
  const targetBuildId = updateState.remoteBuildId;
  updateState = { status: 'idle', remoteBuildId: null, remoteVersion: null };

  if (typeof window === 'undefined') return;

  if (!('serviceWorker' in navigator)) {
    if (reloadPage) window.location.reload();
    return;
  }

  let reloaded = false;
  const doReload = () => {
    if (!reloadPage || reloaded) return;
    reloaded = true;
    window.location.reload();
  };

  try {
    let reg = swRegistration || (await navigator.serviceWorker.getRegistration());

    // If a new remote build was detected, ensure the build-scoped SW (`/sw.js?b=<targetBuildId>`)
    // is registered so we never reload into a stale edge-cached `/sw.js`.
    if (targetBuildId && navigator.onLine) {
      const expectedQuery = `b=${encodeURIComponent(targetBuildId)}`;
      const activeUrl = reg?.active?.scriptURL || '';
      const installingUrl = reg?.installing?.scriptURL || '';
      if (!activeUrl.includes(expectedQuery) && !installingUrl.includes(expectedQuery)) {
        reg = (await registerBuildScopedSW(targetBuildId).catch(() => reg)) || reg;
      }
    } else if (reg && !reg.installing && !reg.waiting && navigator.onLine) {
      await reg.update().catch(() => {});
    }

    // If the user clicked Update while the new SW is still finishing background precache,
    // wait briefly for it to activate so the reload serves 100% from local Cache Storage.
    const installing = reg?.installing;
    if (installing && installing.state !== 'activated' && installing.state !== 'redundant') {
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          installing.removeEventListener('statechange', onState);
          navigator.serviceWorker.removeEventListener('controllerchange', finish);
          resolve();
        };
        const onState = () => {
          if (installing.state === 'activated' || installing.state === 'redundant') {
            finish();
          }
        };
        installing.addEventListener('statechange', onState);
        navigator.serviceWorker.addEventListener('controllerchange', finish, { once: true });
        const timer = setTimeout(finish, 6000);
      });
    }

    // Legacy transition safety: if an older prompt-mode SW is still waiting, nudge and await activation
    const waiting = reg?.waiting;
    if (waiting) {
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          navigator.serviceWorker.removeEventListener('controllerchange', finish);
          waiting.removeEventListener('statechange', onStateChange);
          resolve();
        };
        const onStateChange = () => {
          if (waiting.state === 'activated' || waiting.state === 'redundant') {
            finish();
          }
        };
        navigator.serviceWorker.addEventListener('controllerchange', finish, { once: true });
        waiting.addEventListener('statechange', onStateChange);
        const timer = setTimeout(finish, 3500);

        try {
          waiting.postMessage({ type: 'SKIP_WAITING' });
        } catch {
          if (updateSWFn) {
            Promise.resolve(updateSWFn(false)).catch(() => {});
          }
          finish();
        }
      });
    }
  } catch {
    // Ignore and proceed to reload
  }

  doReload();
};

/**
 * Collect live local vs edge build diff + Service Worker & Cache Storage diagnostics.
 * Used by the beta/staging App & Cache diagnostics panel.
 */
export const getPWADiagnostics = async () => {
  const local = getBuildInfo();
  const remote = await fetchRemoteBuildMeta();

  let swState = 'unsupported';
  let swControlled = false;
  let swWaiting = false;
  let swInstalling = false;

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    swControlled = Boolean(navigator.serviceWorker.controller);
    try {
      const reg = swRegistration || (await navigator.serviceWorker.getRegistration());
      if (!reg) {
        swState = 'unregistered';
      } else {
        swWaiting = Boolean(reg.waiting);
        swInstalling = Boolean(reg.installing);
        swState = reg.installing
          ? 'installing'
          : reg.waiting
            ? 'waiting'
            : reg.active
              ? reg.active.state
              : 'registered';
      }
    } catch {
      swState = 'error';
    }
  }

  const cacheBuckets = [];
  let totalCachedFiles = 0;
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const names = await caches.keys();
      const details = await Promise.all(
        names.map(async (name) => {
          try {
            const cache = await caches.open(name);
            const keys = await cache.keys();
            return { name, entries: keys.length };
          } catch {
            return { name, entries: 0 };
          }
        })
      );
      for (const d of details) {
        cacheBuckets.push(d);
        totalCachedFiles += d.entries;
      }
    } catch {
      // Ignore cache enumeration failures
    }
  }

  let storageUsageBytes = null;
  let storageQuotaBytes = null;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      storageUsageBytes = typeof est.usage === 'number' ? est.usage : null;
      storageQuotaBytes = typeof est.quota === 'number' ? est.quota : null;
    } catch {
      // Ignore storage estimate errors
    }
  }

  const isUpToDate =
    !remote?.buildId || local.buildId === 'dev' ? true : remote.buildId === local.buildId;

  return {
    checkedAt: new Date().toISOString(),
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    local,
    remote,
    isUpToDate,
    sw: {
      state: swState,
      controlled: swControlled,
      waiting: swWaiting,
      installing: swInstalling,
    },
    caches: {
      buckets: cacheBuckets.sort((a, b) => a.name.localeCompare(b.name)),
      totalFiles: totalCachedFiles,
      usageBytes: storageUsageBytes,
      quotaBytes: storageQuotaBytes,
    },
  };
};

/**
 * Nuclear cache renewal (beta/staging testing tool):
 * Unregisters all service workers, deletes every Cache Storage bucket, clears stale version
 * cache keys (preserving user authentication cookies/session), and performs a cache-busted reload.
 */
export const forceClearCacheAndRenew = async () => {
  updateState = { status: 'idle', remoteBuildId: null, remoteVersion: null };

  if (typeof window === 'undefined') return;

  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((r) => r.unregister().catch(() => false)));
    }
  } catch {
    // Ignore SW unregister errors
  }

  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
    }
  } catch {
    // Ignore cache deletion errors
  }

  try {
    localStorage.removeItem('app_version_cache_v2');
    sessionStorage.removeItem('pwa_update_available');
  } catch {
    // Ignore storage errors
  }

  try {
    const url = new URL(window.location.href);
    url.searchParams.set('_renew', Date.now().toString(36));
    window.location.replace(url.toString());
  } catch {
    window.location.reload();
  }
};
