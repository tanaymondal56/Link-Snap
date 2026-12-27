import { registerSW } from 'virtual:pwa-register';

let updateSWFn = null;
let swRegistration = null;
let isRegistered = false;
let pendingRefresh = false;
let lastUpdateCheckAt = 0;

const UPDATE_CHECK_THROTTLE_MS = 15 * 1000;

const isStandalonePWA = () => {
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

        // If standard browser tab (not standalone installed PWA), auto-activate the waiting worker
        // so that lazy chunk imports match the latest build assets without waiting for a manual prompt
        if (!isStandalonePWA() && updateSWFn) {
          console.log('[PWA] Standard browser mode detected - activating waiting service worker');
          updateSWFn(false);
        }
      },
      onNeedReload() {
        console.log('[PWA] Service worker updated and controlling clients');
        window.dispatchEvent(new CustomEvent('pwa-controller-changed'));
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

        // Periodic fallback check every 60 seconds while active and online
        setInterval(() => {
          if (document.visibilityState === 'visible') {
            checkForPWAUpdate();
          }
        }, 60 * 1000);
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
 */
export const updateAppServiceWorker = async (reloadPage = true) => {
  pendingRefresh = false;

  // Directly nudge any waiting worker in case registerSW missed the reference (iOS standalone edge case)
  try {
    const reg =
      swRegistration ||
      (typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? await navigator.serviceWorker.getRegistration()
        : null);
    if (reg?.waiting) {
      reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    }
  } catch {
    // Ignore
  }

  if (updateSWFn) {
    await updateSWFn(reloadPage);
  } else if (reloadPage && typeof window !== 'undefined') {
    window.location.reload();
  }
};
