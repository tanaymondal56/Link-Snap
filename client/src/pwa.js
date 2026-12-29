import { registerSW } from 'virtual:pwa-register';

let updateSWFn = null;
let swRegistration = null;
let isRegistered = false;
let listenersAttached = false;
let pendingRefresh = false;
let lastUpdateCheckAt = 0;

const UPDATE_CHECK_THROTTLE_MS = 15 * 1000;
const PERIODIC_UPDATE_INTERVAL_MS = 5 * 60 * 1000;

export const isStandalonePWA = () => {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches ||
    window.navigator.standalone === true ||
    document.referrer.includes('android-app://')
  );
};

const notifyNeedRefresh = () => {
  pendingRefresh = true;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pwa-need-refresh'));
  }
};

/**
 * Trigger a throttled Service Worker update check (safe for iOS PWA foregrounding).
 */
export const checkForPWAUpdate = (force = false) => {
  if (typeof navigator === 'undefined' || !navigator.onLine || !swRegistration) return;
  const now = Date.now();
  if (!force && now - lastUpdateCheckAt < UPDATE_CHECK_THROTTLE_MS) return;
  lastUpdateCheckAt = now;

  swRegistration.update().catch(() => {});
};

/**
 * Returns true if an activated SW update is waiting for the user to reload.
 */
export const hasPendingPWAUpdate = () => pendingRefresh;

/**
 * Initialize and register Service Worker immediately on app startup.
 * Guarantees that the PWA is installed and offline-capable without relying on lazy-loaded components.
 */
export const initPWA = () => {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || isRegistered) return;
  isRegistered = true;

  try {
    updateSWFn = registerSW({
      immediate: true,
      onNeedReload() {
        // Fired by vite-plugin-pwa (autoUpdate mode) ONLY once when a newly deployed SW
        // has finished activating and controlling the client.
        console.log('[PWA] New service worker activated, notifying UI to reload');
        notifyNeedRefresh();
      },
      onNeedRefresh() {
        console.log('[PWA] New service worker ready, dispatching update notification');
        notifyNeedRefresh();
      },
      onOfflineReady() {
        console.log('[PWA] App precache complete - ready for offline usage');
        window.dispatchEvent(new CustomEvent('pwa-offline-ready'));
      },
      onRegisteredSW(swScriptUrl, registration) {
        if (!registration) return;
        swRegistration = registration;

        // Immediate update check on startup
        checkForPWAUpdate(true);

        if (listenersAttached) return;
        listenersAttached = true;

        // iOS Safari freezes background setInterval timers when suspended —
        // check immediately whenever the PWA returns to foreground or reconnects
        const onResume = () => {
          if (document.visibilityState === 'visible') {
            checkForPWAUpdate();
          }
        };
        document.addEventListener('visibilitychange', onResume);
        window.addEventListener('pageshow', () => checkForPWAUpdate());
        window.addEventListener('focus', () => checkForPWAUpdate());
        window.addEventListener('online', () => checkForPWAUpdate(true));

        // Lightweight periodic fallback check while active and online
        setInterval(() => {
          if (document.visibilityState === 'visible') {
            checkForPWAUpdate();
          }
        }, PERIODIC_UPDATE_INTERVAL_MS);
      },
      onRegisterError(err) {
        console.warn('[PWA] Service worker registration failed:', err);
      },
    });
  } catch (err) {
    console.warn('[PWA] registerSW error:', err);
  }
};

/**
 * Reload the app into the newly activated service worker.
 * With registerType: 'autoUpdate' + skipWaiting: true, new SWs activate immediately
 * so `reg.waiting` is normally null. If a legacy waiting worker is present during a
 * one-time upgrade from an older `prompt`-mode build, wait for it to activate before
 * reloading so the swap is never aborted mid-flight on iOS Safari.
 */
export const updateAppServiceWorker = async (reloadPage = true) => {
  pendingRefresh = false;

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
    const waiting = reg?.waiting;

    if (!waiting) {
      doReload();
      return;
    }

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
  } catch {
    // Ignore errors and fall through to reload
  }

  doReload();
};
