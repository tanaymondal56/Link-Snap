import { registerSW } from 'virtual:pwa-register';

const APP_BUILD_ID = typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev';
const UPDATE_CHECK_THROTTLE_MS = 15 * 1000;
const PERIODIC_UPDATE_INTERVAL_MS = 60 * 1000;
const BUILD_META_TIMEOUT_MS = 5000;

let updateSWFn = null;
let swRegistration = null;
let isRegistered = false;
let listenersAttached = false;
let lastUpdateCheckAt = 0;
let inflightCheckPromise = null;

const watchedWorkers = new WeakSet();

// Live update state shared with UI: 'idle' | 'downloading' | 'ready'
let updateState = {
  status: 'idle',
  remoteBuildId: null,
  remoteVersion: null,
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
const watchWorkerLifecycle = (worker) => {
  if (!worker || watchedWorkers.has(worker)) return;
  watchedWorkers.add(worker);

  // Capture BEFORE activation: clients.claim() sets navigator.serviceWorker.controller
  // during activate, so checking inside statechange would falsely trigger on first-ever visits.
  const hadController = Boolean(navigator.serviceWorker?.controller);
  if (!hadController) return;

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
      const meta = await fetchRemoteBuildMeta();

      if (meta && meta.buildId !== APP_BUILD_ID) {
        // Fresh deployment confirmed on edge — show update pill immediately & pull SW in background
        emitUpdateState({
          status: swRegistration ? 'downloading' : 'ready',
          remoteBuildId: meta.buildId,
          remoteVersion: meta.version || null,
        });

        if (swRegistration) {
          let updateOk = true;
          try {
            await swRegistration.update();
          } catch {
            updateOk = false;
          }

          if (!updateOk) {
            // Network blip while pulling sw.js — revert to idle so next check retries cleanly
            updateState = { status: 'idle', remoteBuildId: null, remoteVersion: null };
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('pwa-update-state', { detail: { ...updateState } }));
            }
            return;
          }

          if (swRegistration.installing) {
            watchWorkerLifecycle(swRegistration.installing);
          } else if (swRegistration.waiting) {
            watchWorkerLifecycle(swRegistration.waiting);
            emitUpdateState({ status: 'ready' });
          } else {
            // New SW already finished installing & activating in the background
            emitUpdateState({ status: 'ready' });
          }
        }
        return;
      }

      // If buildId matches (or in dev/fallback), only force a SW check on explicit startup/online triggers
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
            watchWorkerLifecycle(registration.installing);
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
  const hadRemoteBuild = Boolean(updateState.remoteBuildId);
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
    const reg = swRegistration || (await navigator.serviceWorker.getRegistration());

    // If a new remote build was detected and no install is in flight yet, nudge reg.update()
    // once so we never reload into a stale precached index.html.
    if (reg && hadRemoteBuild && !reg.installing && !reg.waiting && navigator.onLine) {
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
