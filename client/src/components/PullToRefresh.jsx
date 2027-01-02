import { useState, useRef, useCallback, useEffect } from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import showToast from '../utils/toastUtils';

/**
 * PullToRefresh Component - Dual-Mode PWA Native-like
 * Works in PWA standalone mode where browser native pull-to-refresh is disabled.
 *
 * Dual-mode refresh:
 * - Normal pull (70px..117px): Smooth in-place soft data refresh (keeps scroll & app state).
 * - Deep pull (>= 118px) OR pulling again within 4s of a soft refresh: Full page reload.
 */
const PullToRefresh = ({ children, onRefresh, onHardRefresh, disabled = false }) => {
  const containerRef = useRef(null);
  const [pullDistance, setPullDistance] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isHardRefreshing, setIsHardRefreshing] = useState(false);
  const [isPulling, setIsPulling] = useState(false);
  const startYRef = useRef(0);
  const startXRef = useRef(0);
  const isPullingRef = useRef(false);
  const isAtTopOnStartRef = useRef(false);
  const crossedHardRef = useRef(false);
  const pullDistanceRef = useRef(0);
  const lastSoftRefreshAtRef = useRef(0);
  const [isPWA, setIsPWA] = useState(false);
  const rafRef = useRef(null);

  const THRESHOLD = 70;
  const HARD_THRESHOLD = 118;
  const MAX_PULL = 140;
  const RESISTANCE = 0.42;
  const PULL_ACTIVATION_PX = 14; // Dead-zone so micro-jitter / normal scrolling never shakes the page
  const DOUBLE_PULL_WINDOW_MS = 4000;

  const hasHardRefresh = typeof onHardRefresh === 'function';

  // Detect if running as PWA standalone
  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true ||
      document.referrer.includes('android-app://');
    setIsPWA(isStandalone);
  }, []);

  // Check if modal or native dialog is open
  const isModalOpen = useCallback(() => {
    return (
      document.body.hasAttribute('data-modal-open') ||
      Boolean(document.querySelector('dialog[open]'))
    );
  }, []);

  // Find the scrollable parent container
  const getScrollableParent = useCallback((element) => {
    let current = element;
    while (current && current !== document.body) {
      const style = window.getComputedStyle(current);
      const overflow = style.overflow + style.overflowY;
      if (overflow.includes('scroll') || overflow.includes('auto')) {
        if (current.scrollHeight > current.clientHeight) {
          return current;
        }
      }
      current = current.parentElement;
    }
    return null;
  }, []);

  // Check if at absolute top of scroll (with 1px tolerance)
  const isAtTop = useCallback(() => {
    if (window.scrollY > 1) return false;

    if (containerRef.current) {
      const scrollableParent = getScrollableParent(containerRef.current);
      if (scrollableParent && scrollableParent.scrollTop > 1) {
        return false;
      }
    }

    const mainContent = document.getElementById('main-content');
    if (mainContent && mainContent.scrollTop > 1) {
      return false;
    }

    return true;
  }, [getScrollableParent]);

  const handleTouchStart = useCallback(
    (e) => {
      if (disabled || isRefreshing || !isPWA) return;
      if (isModalOpen()) return;

      const target = e.target;
      if (
        target?.closest?.(
          '[data-modal-content], dialog[open], input, textarea, select, .overflow-x-auto, table'
        )
      ) {
        return;
      }

      if (!isAtTop()) {
        isAtTopOnStartRef.current = false;
        return;
      }

      isAtTopOnStartRef.current = true;
      crossedHardRef.current = false;
      pullDistanceRef.current = 0;
      startYRef.current = e.touches[0].clientY;
      startXRef.current = e.touches[0].clientX;
      isPullingRef.current = true;
      setIsPulling(true);
    },
    [disabled, isRefreshing, isPWA, isAtTop, isModalOpen]
  );

  const handleTouchMove = useCallback(
    (e) => {
      if (!isPullingRef.current || disabled || isRefreshing || !isPWA) return;

      if (isModalOpen() || !isAtTopOnStartRef.current || !isAtTop()) {
        isPullingRef.current = false;
        setIsPulling(false);
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        pullDistanceRef.current = 0;
        setPullDistance(0);
        return;
      }

      const currentY = e.touches[0].clientY;
      const currentX = e.touches[0].clientX;
      const deltaY = currentY - startYRef.current;
      const deltaX = currentX - startXRef.current;

      // Cancel pull-to-refresh on horizontal swipes (e.g., tabs, tables, carousels)
      if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 8) {
        isPullingRef.current = false;
        setIsPulling(false);
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        pullDistanceRef.current = 0;
        setPullDistance(0);
        return;
      }

      if (deltaY > PULL_ACTIVATION_PX) {
        const effectiveDelta = deltaY - PULL_ACTIVATION_PX;
        const pull = Math.min(MAX_PULL, effectiveDelta * RESISTANCE);
        pullDistanceRef.current = pull;
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        rafRef.current = requestAnimationFrame(() => {
          if (hasHardRefresh && pull >= HARD_THRESHOLD && !crossedHardRef.current) {
            crossedHardRef.current = true;
            if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
              try {
                navigator.vibrate([12, 24, 12]);
              } catch {
                // Ignore vibration restrictions
              }
            }
          } else if (pull < HARD_THRESHOLD) {
            crossedHardRef.current = false;
          }
          setPullDistance(pull);
        });

        if (e.cancelable) {
          e.preventDefault();
        }
      } else {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        pullDistanceRef.current = 0;
        setPullDistance(0);
      }
    },
    [disabled, isRefreshing, isPWA, isAtTop, isModalOpen, hasHardRefresh]
  );

  const handleTouchCancel = useCallback(() => {
    isPullingRef.current = false;
    isAtTopOnStartRef.current = false;
    crossedHardRef.current = false;
    pullDistanceRef.current = 0;
    setIsPulling(false);
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    setPullDistance(0);
  }, []);

  const handleTouchEnd = useCallback(async () => {
    if (!isPullingRef.current || disabled || !isPWA) return;

    const finalPull = Math.max(pullDistance, pullDistanceRef.current);
    isPullingRef.current = false;
    isAtTopOnStartRef.current = false;
    crossedHardRef.current = false;
    pullDistanceRef.current = 0;
    setIsPulling(false);

    if (rafRef.current) cancelAnimationFrame(rafRef.current);

    const isRecentSecondPull =
      hasHardRefresh &&
      lastSoftRefreshAtRef.current > 0 &&
      Date.now() - lastSoftRefreshAtRef.current < DOUBLE_PULL_WINDOW_MS;

    const shouldHardReload =
      hasHardRefresh && (finalPull >= HARD_THRESHOLD || (finalPull >= THRESHOLD && isRecentSecondPull));

    if (finalPull >= THRESHOLD && (onRefresh || onHardRefresh)) {
      setIsRefreshing(true);
      setIsHardRefreshing(shouldHardReload);

      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate(shouldHardReload ? [15, 30, 15] : 15);
        } catch {
          // Ignore vibration permission or iframe policy restrictions
        }
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        showToast.info("You're offline. Reconnect to refresh data.");
        setTimeout(() => {
          setIsRefreshing(false);
          setIsHardRefreshing(false);
          setPullDistance(0);
        }, 300);
        return;
      }

      try {
        if (shouldHardReload) {
          lastSoftRefreshAtRef.current = 0;
          await onHardRefresh();
        } else if (onRefresh) {
          const handled = await onRefresh();
          if (handled === false && hasHardRefresh) {
            lastSoftRefreshAtRef.current = 0;
            await onHardRefresh();
          } else {
            lastSoftRefreshAtRef.current = Date.now();
          }
        } else if (hasHardRefresh) {
          await onHardRefresh();
        }
      } finally {
        setTimeout(() => {
          setIsRefreshing(false);
          setIsHardRefreshing(false);
          setPullDistance(0);
        }, 200);
      }
    } else {
      setPullDistance(0);
    }
  }, [pullDistance, onRefresh, onHardRefresh, hasHardRefresh, disabled, isPWA]);

  // Cleanup RAF on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // Don't render pull UI if not in PWA mode
  if (!isPWA) {
    return <>{children}</>;
  }

  const progress = Math.min(1, pullDistance / THRESHOLD);
  const isHardStage = hasHardRefresh && (isHardRefreshing || pullDistance >= HARD_THRESHOLD);
  const isTransformed = isRefreshing || pullDistance > 0;
  const showLabel = isRefreshing || pullDistance >= THRESHOLD * 0.85;

  const statusLabel = isRefreshing
    ? isHardRefreshing
      ? 'Reloading page...'
      : 'Refreshing...'
    : isHardStage
      ? 'Release for full reload'
      : pullDistance >= THRESHOLD
        ? hasHardRefresh
          ? 'Release to refresh · pull deeper to reload'
          : 'Release to refresh'
        : 'Pull to refresh';

  return (
    <div
      ref={containerRef}
      className="relative"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      style={{ touchAction: pullDistance > 0 ? 'none' : 'pan-y' }}
    >
      {/* Pull indicator */}
      <div
        className="fixed left-1/2 z-[9999] pointer-events-none flex flex-col items-center gap-1.5"
        style={{
          top: 16,
          transform: 'translateX(-50%)',
          opacity: pullDistance > 5 || isRefreshing ? 1 : 0,
          transition: 'opacity 0.15s ease-out',
        }}
      >
        <div
          className={`flex items-center justify-center w-10 h-10 rounded-full shadow-lg border transition-colors duration-150 ${
            isHardStage
              ? 'bg-violet-950/95 border-violet-400/60 shadow-violet-500/25'
              : 'bg-gray-900/95 border-gray-700/50'
          } ${isRefreshing ? 'animate-spin' : ''}`}
          style={{
            transform: isRefreshing
              ? 'none'
              : `rotate(${progress * 180}deg) scale(${0.8 + progress * 0.2})`,
            transition: isPulling ? 'none' : 'transform 0.2s cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          {isHardStage ? (
            <RotateCcw className="w-5 h-5 text-violet-300" />
          ) : (
            <RefreshCw
              className={`w-5 h-5 transition-colors duration-150 ${
                progress >= 1 || isRefreshing ? 'text-blue-400' : 'text-gray-400'
              }`}
            />
          )}
        </div>
        {showLabel && (
          <span
            className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap border shadow-md ${
              isHardStage
                ? 'bg-violet-950/95 border-violet-400/40 text-violet-200'
                : 'bg-gray-900/95 border-white/10 text-gray-200'
            }`}
          >
            {statusLabel}
          </span>
        )}
      </div>

      {/* Content — avoid setting transform/will-change at rest so sticky/fixed children never jitter */}
      <div
        style={
          isTransformed
            ? {
                transform: `translateY(${isRefreshing ? 48 : Math.min(64, pullDistance * 0.48)}px)`,
                transition: isPulling ? 'none' : 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)',
                willChange: 'transform',
              }
            : undefined
        }
      >
        {children}
      </div>
    </div>
  );
};

export default PullToRefresh;
