import { Link, Outlet } from 'react-router';
import { useAuth } from '../context/AuthContext';
import { User, Shield, Sparkles, Crown } from 'lucide-react';
import { useState, useEffect } from 'react';
import { hasUnseenChangelog, markChangelogAsSeen } from '../config/version';
import { useAppVersion } from '../hooks/useAppVersion';
import { hasTrustedDeviceMarker } from '../utils/deviceAuth';
import OfflineIndicator from '../components/OfflineIndicator';
import LazyPullToRefresh from '../components/LazyPullToRefresh';
import { prefetchRoute } from '../utils/prefetch';
import { checkForPWAUpdate, hasPendingPWAUpdate, updateAppServiceWorker } from '../pwa';
import { triggerSoftRefresh } from '../utils/queryCache';

const IP_WHITELIST_CACHE_KEY = 'ls_ip_whitelisted';
const IP_WHITELIST_TTL_MS = 15 * 60 * 1000; // 15 minutes

const readCachedIpWhitelist = () => {
  try {
    const raw = sessionStorage.getItem(IP_WHITELIST_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      typeof parsed?.value === 'boolean' &&
      typeof parsed?.expiresAt === 'number' &&
      Date.now() < parsed.expiresAt
    ) {
      return parsed.value;
    }
    sessionStorage.removeItem(IP_WHITELIST_CACHE_KEY);
  } catch {
    // Ignore storage errors (private browsing / restricted storage)
  }
  return null;
};

const writeCachedIpWhitelist = (value) => {
  try {
    sessionStorage.setItem(
      IP_WHITELIST_CACHE_KEY,
      JSON.stringify({ value: Boolean(value), expiresAt: Date.now() + IP_WHITELIST_TTL_MS })
    );
  } catch {
    // Ignore storage errors
  }
};

const PublicLayout = () => {
  const { user, loading, logout, openAuthModal, isAdmin } = useAuth();
  const userId = user?._id || user?.id;
  const appVersion = useAppVersion();
  const [isWhitelistedIP, setIsWhitelistedIP] = useState(() => readCachedIpWhitelist() === true);
  const [showNewBadge, setShowNewBadge] = useState(() => hasUnseenChangelog(appVersion));

  // Re-check changelog status when the live API version updates
  useEffect(() => {
    setShowNewBadge(hasUnseenChangelog(appVersion));
  }, [appVersion]);

  // Check if current IP is whitelisted for admin access (only when not logged in)
  useEffect(() => {
    // Skip check if user is logged in - they'll see admin link via isAdmin
    if (user) return;

    // Serve cached UI-only hint when valid (backend always enforces actual access)
    const cached = readCachedIpWhitelist();
    if (cached !== null) {
      setIsWhitelistedIP(cached);
      return;
    }

    const controller = new AbortController();

    // Check the HTTP status for whitelisted but not authenticated
    const checkWithStatus = async () => {
      try {
        // Use native fetch with minimal footprint - only checking IP whitelist status
        // Use relative /api path in production to leverage the proxy function
        const baseUrl = import.meta.env.PROD ? '/api' : (import.meta.env.VITE_API_URL || 'http://localhost:5000/api');
        const response = await fetch(`${baseUrl}/admin/ip-check`, {
          method: 'HEAD', // Use HEAD to minimize response size
          credentials: 'include',
          signal: controller.signal,
        });

        if (controller.signal.aborted) return;

        // 200 = IP is whitelisted
        // 404 = endpoint not found (fallback to old method)
        // Other = IP not whitelisted
        if (response.ok) {
          setIsWhitelistedIP(true);
          writeCachedIpWhitelist(true);
        } else if (response.status === 404) {
          // Fallback: try old endpoint but suppress 401 logging
          const fallbackResponse = await fetch(`${baseUrl}/admin/stats`, {
            method: 'GET',
            credentials: 'include',
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          // 200, 401, 403 all mean IP is allowed to see the route
          const allowed =
            fallbackResponse.ok ||
            fallbackResponse.status === 401 ||
            fallbackResponse.status === 403;
          setIsWhitelistedIP(allowed);
          writeCachedIpWhitelist(allowed);
        } else {
          setIsWhitelistedIP(false);
          writeCachedIpWhitelist(false);
        }
      } catch {
        // Network error / abort - silently fail without caching transient outage
        if (!controller.signal.aborted) setIsWhitelistedIP(false);
      }
    };

    checkWithStatus();

    return () => {
      controller.abort();
    };
  }, [user]);

  // Show admin link for whitelisted IPs OR trusted devices (bio auth enrolled)
  const showAdminLinkForWhitelistedIP = !user && (isWhitelistedIP || hasTrustedDeviceMarker());

  return (
    <div className="min-h-dvh bg-gray-950 text-white flex flex-col">
      <nav className="border-b border-white/10 sm:border-white/5 bg-gray-950/95 sm:bg-gray-950/75 sm:backdrop-blur-xl sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center gap-3">
              <Link
                to="/"
                onClick={() => {
                  // Easter egg: 10 clicks to show credits
                  if (window.handleLogoClick) {
                    window.handleLogoClick();
                  }
                }}
                className="text-2xl font-bold bg-gradient-to-r from-blue-400 via-purple-400 to-pink-400 bg-clip-text text-transparent hover:opacity-80 transition-opacity"
              >
                Link Snap
              </Link>
              {/* Version badge with What's New indicator */}
              <Link
                to="/changelog"
                viewTransition
                onMouseEnter={() => prefetchRoute('/changelog')}
                onFocus={() => prefetchRoute('/changelog')}
                onClick={() => {
                  markChangelogAsSeen(appVersion);
                  setShowNewBadge(false);
                }}
                className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-purple-500/10 border border-purple-500/20 text-purple-400 hover:bg-purple-500/20 hover:text-purple-300 transition-all text-xs font-medium group relative"
              >
                {showNewBadge && (
                  <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.8)]"></span>
                  </span>
                )}
                <Sparkles className="w-3 h-3" />
                <span>v{appVersion}</span>
                {showNewBadge ? (
                  <span className="text-emerald-400 text-[10px] font-semibold">
                    What&apos;s New
                  </span>
                ) : (
                  <span className="text-purple-400/50 text-[10px] group-hover:text-purple-300 transition-colors">
                    Changelog
                  </span>
                )}
              </Link>
            </div>
            <div className="flex items-center gap-2 sm:gap-3">
              {/* Pricing link - always visible */}
              <Link
                to="/pricing"
                viewTransition
                onMouseEnter={() => prefetchRoute('/pricing')}
                onFocus={() => prefetchRoute('/pricing')}
                className="flex items-center gap-1.5 text-amber-400 hover:text-amber-300 px-2 sm:px-3 py-2 rounded-lg text-sm font-medium transition-colors"
              >
                <Crown className="w-4 h-4" />
                <span className="hidden sm:inline">Pricing</span>
              </Link>
              {loading ? (
                // Skeleton loading state - prevents flash of logged-out UI
                <div className="flex items-center gap-2 sm:gap-3 animate-pulse">
                  <div className="w-20 h-9 bg-gray-800 rounded-lg hidden sm:block"></div>
                  <div className="w-24 h-9 bg-gradient-to-r from-blue-600/50 to-purple-600/50 rounded-lg"></div>
                </div>
              ) : user ? (
                <>
                  {isAdmin && (
                    <Link
                      to="/admin-console/overview"
                      viewTransition
                      onMouseEnter={() => prefetchRoute('/admin-console/overview', { userId })}
                      onFocus={() => prefetchRoute('/admin-console/overview', { userId })}
                      className="flex items-center gap-1.5 sm:gap-2 text-amber-400 hover:text-amber-300 px-2 sm:px-3 py-2 rounded-lg text-sm font-medium transition-colors"
                    >
                      <Shield className="w-4 h-4" />
                      <span className="hidden sm:inline">Admin</span>
                    </Link>
                  )}
                  <Link
                    to="/dashboard"
                    viewTransition
                    onMouseEnter={() => prefetchRoute('/dashboard/overview', { userId })}
                    onFocus={() => prefetchRoute('/dashboard/overview', { userId })}
                    className="flex items-center gap-1.5 sm:gap-2 text-gray-300 hover:text-white px-2 sm:px-3 py-2 rounded-lg text-sm font-medium transition-colors"
                  >
                    <User className="w-4 h-4" />
                    <span className="hidden sm:inline">Dashboard</span>
                  </Link>
                  <button
                    onClick={logout}
                    className="text-gray-400 hover:text-white px-2 sm:px-3 py-2 rounded-lg text-sm font-medium transition-colors"
                  >
                    <span className="hidden sm:inline">Logout</span>
                    <span className="sm:hidden">Exit</span>
                  </button>
                </>
              ) : (
                <>
                  {showAdminLinkForWhitelistedIP && (
                    <Link
                      to="/admin"
                      className="flex items-center gap-1.5 sm:gap-2 text-amber-400/70 hover:text-amber-300 px-2 sm:px-3 py-2 rounded-lg text-sm font-medium transition-colors"
                      title="Admin Panel (Whitelisted IP)"
                    >
                      <Shield className="w-4 h-4" />
                      <span className="hidden sm:inline">Admin</span>
                    </Link>
                  )}
                  <button
                    onClick={() => openAuthModal('login')}
                    className="text-gray-300 hover:text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors"
                  >
                    Login
                  </button>
                  <button
                    onClick={() => openAuthModal('register')}
                    className="bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white px-5 py-2 rounded-lg text-sm font-medium transition-all shadow-lg shadow-blue-500/20"
                  >
                    Get Started
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </nav>

      <main className="flex-grow relative">
        <LazyPullToRefresh
          onRefresh={async () => {
            const [handled] = await Promise.all([
              triggerSoftRefresh(),
              checkForPWAUpdate(true).catch(() => {}),
            ]);
            return handled;
          }}
          onHardRefresh={() => {
            if (hasPendingPWAUpdate()) {
              void updateAppServiceWorker(true);
              return;
            }
            window.location.reload();
          }}
        >
          <Outlet />
        </LazyPullToRefresh>
      </main>

      <footer className="bg-gray-950 border-t border-white/5 py-8">
        <div className="max-w-7xl mx-auto px-4 text-center text-gray-400 text-sm flex flex-col items-center gap-2">
          <div className="flex items-center gap-1">
            &copy; {new Date().getFullYear()}{' '}
            <span
              data-covert-trigger="tester"
              style={{ touchAction: 'manipulation' }}
              className="group cursor-pointer select-none"
            >
              <span className="font-bold bg-gradient-to-r from-blue-400 via-purple-500 to-pink-500 bg-clip-text text-transparent inline group-hover:hidden">
                Link Snap
              </span>
              <span className="hidden group-hover:inline font-bold bg-gradient-to-r from-amber-400 via-orange-500 to-red-500 bg-clip-text text-transparent animate-pulse">
                Tanay&apos;s Creation 🚀
              </span>
            </span>
            <span className="text-gray-400">. All rights reserved.</span>
          </div>
          <div className="text-xs text-gray-500">
            <Link
              to="/changelog"
              data-covert-trigger="tester"
              style={{ touchAction: 'manipulation' }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-purple-500/10 border border-purple-500/20 text-purple-400 hover:bg-purple-500/20 hover:text-purple-300 transition-all select-none"
            >
              <Sparkles size={12} />v{appVersion}
            </Link>{' '}
            •{' '}
            <span
              data-covert-trigger="tester"
              style={{ touchAction: 'manipulation' }}
              className="text-gray-400 cursor-pointer select-none"
            >
              Made with ❤️ by <span className="font-semibold bg-gradient-to-r from-emerald-400 via-cyan-400 to-blue-500 bg-clip-text text-transparent">Tanay</span> ✨
            </span>
          </div>
          {/* Legal Links */}
          <div className="flex flex-wrap items-center justify-center gap-3 text-xs text-gray-400 mt-2">
            <Link to="/terms" className="hover:text-gray-200 transition-colors">
              Terms
            </Link>
            <span className="text-gray-600">•</span>
            <Link to="/privacy" className="hover:text-gray-200 transition-colors">
              Privacy
            </Link>
            <span className="text-gray-600">•</span>
            <Link to="/cookies" className="hover:text-gray-200 transition-colors">
              Cookies
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default PublicLayout;
