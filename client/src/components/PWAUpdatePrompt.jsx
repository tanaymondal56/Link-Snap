import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, Sparkles, X, CheckCircle2 } from 'lucide-react';
import {
  getStoredVersion,
  setStoredVersion,
  setShowChangelogAfterUpdate,
  compareVersions,
} from '../config/version';
import { useAppVersion } from '../hooks/useAppVersion';
import { useOffline } from './OfflineIndicator';
import {
  getPWAUpdateState,
  checkForPWAUpdate,
  updateAppServiceWorker,
} from '../pwa';

/**
 * Production-grade non-blocking update banner/pill (Linear / Vercel / Discord style).
 * Appears immediately on both installed PWAs (iOS/Android/Desktop) and standard browser tabs
 * as soon as a new deployment lands, shows live background caching progress, and reloads
 * straight from the warmed local Cache Storage with zero network delay.
 */
const PWAUpdatePrompt = () => {
  const [isUpdating, setIsUpdating] = useState(false);
  const [isSimulated, setIsSimulated] = useState(false);
  const [isDismissed, setIsDismissed] = useState(false);
  const [updateInfo, setUpdateInfo] = useState(() => getPWAUpdateState());
  const { isOffline } = useOffline();

  const rawStoredVersion =
    typeof localStorage !== 'undefined' ? localStorage.getItem('app_version') : null;
  const currentVersion = getStoredVersion();
  const appVersion = useAppVersion();
  const newVersion = updateInfo.remoteVersion || appVersion;

  const hasVersionMismatch =
    Boolean(rawStoredVersion) && compareVersions(newVersion, currentVersion) > 0;

  const hasSwUpdate = updateInfo.status !== 'idle';
  const isDownloading = updateInfo.status === 'downloading';
  // Hide while offline so the pill never overlaps OfflineIndicator on mobile
  const shouldShow = !isOffline && !isDismissed && (isSimulated || hasSwUpdate || hasVersionMismatch);

  // Sync live update state ('idle' -> 'downloading' -> 'ready') from pwa.js
  useEffect(() => {
    let active = true;

    const handleStateChange = (event) => {
      if (!active) return;
      const detail = event?.detail || getPWAUpdateState();
      setUpdateInfo((prev) => {
        // Re-open the pill only if a genuinely newer buildId arrived or status left 'idle'
        if (
          (prev.remoteBuildId && detail.remoteBuildId && detail.remoteBuildId !== prev.remoteBuildId) ||
          (prev.status === 'idle' && detail.status !== 'idle')
        ) {
          setIsDismissed(false);
        }
        return detail;
      });
    };

    window.addEventListener('pwa-update-state', handleStateChange);

    // Sync any state emitted before mount
    const current = getPWAUpdateState();
    if (current.status !== 'idle') {
      setUpdateInfo(current);
    } else {
      void checkForPWAUpdate();
    }

    return () => {
      active = false;
      window.removeEventListener('pwa-update-state', handleStateChange);
    };
  }, []);

  // Support manual simulation trigger from DevCommandCenter
  useEffect(() => {
    const handleManualTrigger = () => {
      setIsSimulated(true);
      setIsDismissed(false);
      setUpdateInfo((prev) => ({
        ...prev,
        status: 'ready',
      }));
    };

    window.addEventListener('pwa-update-manual-trigger', handleManualTrigger);
    return () => window.removeEventListener('pwa-update-manual-trigger', handleManualTrigger);
  }, []);

  const handleUpdate = async () => {
    if (isUpdating) return;
    setIsUpdating(true);

    try {
      // Only advance stored version and show PostUpdateChoiceModal on an actual release version bump
      if (hasVersionMismatch) {
        setShowChangelogAfterUpdate(true);
        setStoredVersion(newVersion);
      }

      // Awaits any in-flight SW precache to finish, then reloads instantaneously from local cache
      await updateAppServiceWorker(true);
    } catch (error) {
      console.error('[PWA] Failed to apply update:', error);
      setIsUpdating(false);
      setShowChangelogAfterUpdate(false);
    }
  };

  if (!shouldShow) return null;

  return createPortal(
    <div
      role="status"
      aria-live="polite"
      className="fixed z-[9990] top-[calc(env(safe-area-inset-top)+0.75rem)] left-1/2 -translate-x-1/2 w-[calc(100%-1.5rem)] max-w-sm sm:top-auto sm:left-auto sm:translate-x-0 sm:bottom-5 sm:right-5 sm:w-auto sm:min-w-[330px] sm:max-w-md font-sans pointer-events-auto"
    >
      <div className="relative overflow-hidden rounded-2xl bg-slate-900/95 sm:backdrop-blur-xl border border-violet-500/30 shadow-2xl shadow-black/60 px-3.5 py-3">
        {/* Subtle top gradient hairline */}
        <div className="absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-violet-500 via-indigo-500 to-cyan-400" />

        <div className="flex items-center gap-3">
          {/* Status Icon */}
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
              isDownloading || isUpdating
                ? 'bg-violet-500/15 border-violet-400/30 text-violet-300'
                : 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
            }`}
          >
            {isDownloading || isUpdating ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : hasVersionMismatch ? (
              <Sparkles className="w-4 h-4" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
          </div>

          {/* Copy */}
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-white leading-tight truncate">
              {hasVersionMismatch
                ? `Update ready · v${newVersion}`
                : isDownloading
                  ? 'New update available'
                  : 'Update ready'}
            </p>
            <p className="text-xs text-slate-400 mt-0.5 truncate">
              {isUpdating
                ? 'Applying latest build…'
                : isDownloading
                  ? 'Caching latest files in background…'
                  : 'Cached & ready for instant refresh'}
            </p>
          </div>

          {/* Action + Dismiss */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleUpdate}
              disabled={isUpdating}
              className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 active:scale-95 text-white text-xs font-semibold shadow-lg shadow-violet-600/25 transition-all disabled:opacity-70 cursor-pointer whitespace-nowrap"
            >
              {isUpdating ? 'Updating…' : 'Update'}
            </button>

            {!isUpdating && (
              <button
                type="button"
                onClick={() => setIsDismissed(true)}
                aria-label="Dismiss update notification"
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default PWAUpdatePrompt;
