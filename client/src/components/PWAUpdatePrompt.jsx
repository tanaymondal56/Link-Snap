import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, Download, Sparkles, AlertCircle, FileText } from 'lucide-react';
import { Link } from 'react-router';
import {
  getStoredVersion,
  setStoredVersion,
  setShowChangelogAfterUpdate,
  compareVersions,
} from '../config/version';
import { useAppVersion } from '../hooks/useAppVersion';
import {
  hasPendingPWAUpdate,
  checkForPWAUpdate,
  isStandalonePWA,
  updateAppServiceWorker,
} from '../pwa';

const UPDATE_LOOP_KEY = 'pwa_update_attempt';
const UPDATE_LOOP_WINDOW_MS = 60 * 1000;
const MAX_UPDATE_ATTEMPTS = 2;

const getRecentUpdateAttempts = () => {
  try {
    const raw = sessionStorage.getItem(UPDATE_LOOP_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    if (!parsed?.ts || Date.now() - parsed.ts > UPDATE_LOOP_WINDOW_MS) {
      sessionStorage.removeItem(UPDATE_LOOP_KEY);
      return 0;
    }
    return Number(parsed.count) || 0;
  } catch {
    return 0;
  }
};

const recordUpdateAttempt = () => {
  try {
    const count = getRecentUpdateAttempts() + 1;
    sessionStorage.setItem(UPDATE_LOOP_KEY, JSON.stringify({ count, ts: Date.now() }));
  } catch {
    // Ignore storage errors
  }
};

const PWAUpdatePrompt = () => {
  const [isUpdating, setIsUpdating] = useState(false);
  const [isSimulated, setIsSimulated] = useState(false);
  // Check PWA status on initial render
  const [isPWA] = useState(() => isStandalonePWA());
  // Loop breaker: never trap the user in an endless reload loop if iOS refuses to swap SWs
  const [loopSuppressed] = useState(() => getRecentUpdateAttempts() >= MAX_UPDATE_ATTEMPTS);
  // Track if the SW signalled a new version is waiting (including events fired before lazy mount)
  const [swNeedsRefresh, setSwNeedsRefresh] = useState(() => hasPendingPWAUpdate());
  const rawStoredVersion =
    typeof localStorage !== 'undefined' ? localStorage.getItem('app_version') : null;
  const currentVersion = getStoredVersion();
  const appVersion = useAppVersion();
  const newVersion = appVersion;

  // Strictly require an existing stored version AND newVersion > currentVersion (semver)
  // so brand-new installs don't trigger a false update prompt when FALLBACK_VERSION lags API
  const hasVersionMismatch =
    Boolean(rawStoredVersion) && compareVersions(newVersion, currentVersion) > 0;

  // Show prompt when there's genuinely something new —
  // either the API reports a newer version OR the SW flagged a waiting worker.
  const shouldBlock =
    (!loopSuppressed || isSimulated) &&
    (isPWA || isSimulated) &&
    (hasVersionMismatch || swNeedsRefresh);

  // After a successful reload the versions should match — clear leftover flags
  // so the prompt doesn't reappear for the same version.
  useEffect(() => {
    if (!hasVersionMismatch && !swNeedsRefresh) {
      sessionStorage.removeItem('pwa_update_available');
    }
  }, [hasVersionMismatch, swNeedsRefresh]);

  // Prevent keyboard shortcuts that might close overlay
  useEffect(() => {
    if (!shouldBlock) return;

    const handleKeyDown = (e) => {
      // Block most keyboard interactions
      if (e.key === 'Escape' || (e.ctrlKey && e.shiftKey && e.key === 'I')) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [shouldBlock]);

  // Listen for background SW refresh signal from pwa.js and check for already-waiting SW on mount
  useEffect(() => {
    let active = true;
    const handleNeedRefresh = () => {
      if (active) setSwNeedsRefresh(true);
    };
    window.addEventListener('pwa-need-refresh', handleNeedRefresh);

    // Catch waiting SW already installed before this lazy component mounted (critical for iOS PWA)
    if (hasPendingPWAUpdate()) {
      setSwNeedsRefresh(true);
    } else if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (active && reg?.waiting) {
            setSwNeedsRefresh(true);
          }
        })
        .catch(() => {});
      checkForPWAUpdate();
    }

    return () => {
      active = false;
      window.removeEventListener('pwa-need-refresh', handleNeedRefresh);
    };
  }, []);

  // Listen for manual simulation trigger from DevCommandCenter
  useEffect(() => {
    const handleManualTrigger = () => {
      console.log('[PWA] Manual update simulation triggered');
      setIsSimulated(true);
      setSwNeedsRefresh(true);
    };

    window.addEventListener('pwa-update-manual-trigger', handleManualTrigger);
    return () => window.removeEventListener('pwa-update-manual-trigger', handleManualTrigger);
  }, []);

  const handleUpdate = async () => {
    setIsUpdating(true);
    try {
      // Track reload attempts so a wedged iOS SW can never trap the user in an infinite loop
      recordUpdateAttempt();
      // Clear all update flags so prompt doesn't re-appear after reload
      sessionStorage.removeItem('pwa_update_available');
      // Set flag to show changelog after page reloads
      setShowChangelogAfterUpdate(true);
      // Update stored version to the new version
      setStoredVersion(appVersion);

      // Deterministically activate waiting SW (with stuck-SW recovery) and reload once
      await updateAppServiceWorker(true);
    } catch (error) {
      console.error('Failed to update:', error);
      setIsUpdating(false);
      setShowChangelogAfterUpdate(false);
      // Restore the flag if update failed
      sessionStorage.setItem('pwa_update_available', 'true');
    }
  };

  // Only show for installed PWA users when there's an update
  if (!shouldBlock) return null;

  // Use Portal to render at the end of body, ensuring reliable z-index stacking
  return createPortal(
    <div className="fixed inset-0 z-[9999] font-sans">
      {/* Backdrop overlay - Blocks all interactions behind it */}
      <div
        className="absolute inset-0 bg-black/90 sm:backdrop-blur-md"
        style={{ pointerEvents: 'auto' }}
      />

      {/* Update prompt - Centered and Interactive */}
      <div className="absolute inset-0 flex items-center justify-center p-4 pointer-events-none">
        <div className="w-full max-w-sm bg-gradient-to-br from-violet-600 via-purple-600 to-indigo-700 rounded-2xl shadow-2xl shadow-purple-500/30 border border-purple-400/20 overflow-hidden animate-in zoom-in-95 duration-300 pointer-events-auto">
          {/* Header */}
          <div className="px-5 py-4 flex items-center gap-3 border-b border-white/10">
            <div className="w-10 h-10 rounded-full bg-white/20 flex items-center justify-center">
              <Sparkles className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 className="text-white font-bold text-lg">Update Required</h2>
              <p className="text-white/60 text-xs">New version available</p>
            </div>
          </div>

          {/* Content */}
          <div className="px-5 py-5">
            {/* Version badges */}
            <div className="flex items-center justify-center gap-3 mb-4">
              <div className="text-center">
                <p className="text-white/40 text-[10px] uppercase tracking-wider mb-1">Current</p>
                <span className="px-3 py-1 rounded-full bg-white/10 text-white/70 text-xs font-mono">
                  v{currentVersion}
                </span>
              </div>
              <div className="text-white/30">→</div>
              <div className="text-center">
                <p className="text-white/40 text-[10px] uppercase tracking-wider mb-1">New</p>
                <span className="px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-xs font-mono border border-emerald-500/30">
                  v{newVersion}
                </span>
              </div>
            </div>

            {/* Alert box */}
            <div className="bg-white/10 rounded-xl p-3 mb-4 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-300 mt-0.5 flex-shrink-0" />
              <p className="text-white/90 text-sm leading-relaxed">
                An important update is available. Please update now to continue using Link Snap with
                all features working correctly.
              </p>
            </div>

            {/* Changelog link */}
            <Link
              to="/changelog"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-1.5 text-white/50 hover:text-white/80 text-xs mb-5 transition-colors"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>See what&apos;s new in this update</span>
            </Link>

            {/* Update button */}
            <button
              onClick={handleUpdate}
              disabled={isUpdating}
              className="w-full px-4 py-3 rounded-xl bg-white text-purple-600 text-sm font-bold hover:bg-white/90 transition-all flex items-center justify-center gap-2 disabled:opacity-70 shadow-lg shadow-black/20 cursor-pointer"
            >
              {isUpdating ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  Updating...
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  Update Now
                </>
              )}
            </button>
          </div>

          {/* Progress bar for visual feedback */}
          {isUpdating && (
            <div className="h-1 bg-white/20 overflow-hidden">
              <div className="h-full bg-white animate-pulse w-full" />
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default PWAUpdatePrompt;
