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

  if (swRegistration.waiting) {
    notifyNeedRefresh();
  }
  swRegistration.update().catch(() => {});
};

/**
 * Returns true if a waiting Service Worker was already detected before lazy UI mounted.
 */
export const hasPendingPWAUpdate = () => pendingRefresh || Boolean(swRegistration?.waiting);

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

        // If a waiting SW already exists on startup (common on iOS standalone PWAs), surface it immediately
        if (registration.waiting) {
          notifyNeedRefresh();
        }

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
 * Trigger immediate activation of the waiting service worker.
 * Handles iOS Safari standalone PWA quirks where `workbox-window`'s `controlling` event
 * may not fire with `isUpdate: true` or a waiting worker may wedge across suspended sessions.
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
      // No waiting worker (e.g. API-only version bump) — simply reload once
      doReload();
      return;
    }

    // Wait for the waiting SW to actually take control (or activate) before reloading
    const activated = await new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
        waiting.removeEventListener('statechange', onStateChange);
        resolve(ok);
      };

      const onControllerChange = () => finish(true);
      const onStateChange = () => {
        if (waiting.state === 'activated' || waiting.state === 'redundant') {
          finish(waiting.state === 'activated');
        }
      };

      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange, { once: true });
      waiting.addEventListener('statechange', onStateChange);

      const timer = setTimeout(() => finish(false), 3500);

      // Post SKIP_WAITING directly to the waiting worker (reliable on iOS standalone PWAs)
      try {
        waiting.postMessage({ type: 'SKIP_WAITING' });
      } catch {
        // Fallback to registerSW's wrapper if direct postMessage fails
        if (updateSWFn) {
          Promise.resolve(updateSWFn(false)).catch(() => {});
        }
      }
    });

    // iOS Safari recovery: if the waiting worker stayed wedged after 3.5s, unregister it and
    // clear precache storage so the reload fetches fresh assets instead of looping infinitely.
    if (!activated) {
      console.warn('[PWA] Waiting SW did not activate within 3.5s — resetting stuck registration');
      try {
        await reg.unregister();
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(
            keys
              .filter((k) => k.includes('precache') || k.startsWith('workbox-'))
              .map((k) => caches.delete(k))
          );
        }
      } catch (resetErr) {
        console.warn('[PWA] Failed to reset stuck SW:', resetErr);
      }
    }

    doReload();
  } catch (err) {
    console.warn('[PWA] updateAppServiceWorker error:', err);
    doReload();
  }
};
