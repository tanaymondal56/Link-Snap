import { useState, useEffect, useRef, useCallback, lazy, Suspense, useMemo } from 'react';
import { sanitizeHref } from '../utils/urlUtils';
import { getTierConfig } from '../config/subscriptionTiers';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { useConfirm } from '../context/ConfirmContext';
import { useAuth } from '../context/AuthContext';
import {
  Copy,
  Check,
  Trash2,
  ExternalLink,
  BarChart2,
  Plus,
  Search,
  AlertCircle,
  Link as LinkIcon,
  X,
  Download,
  Edit3,
  Sparkles,
  QrCode,
  Share2,
  Ban,
  RefreshCw,
  Clock,
  Lock,
  Smartphone,
  Timer,
  CalendarClock,
  Target,
  ShieldAlert,
  List,
  ChevronDown,
  Info,
  Eye,
  Tablet,
  Monitor,
} from 'lucide-react';
import { formatDate } from '../utils/dateUtils';
import api from '../api/axios';
import showToast from '../utils/toastUtils';
import { handleApiError } from '../utils/errorHandler';
import { QRCodeSVG } from 'qrcode.react';
import { getShortUrl, getDisplayShortUrl } from '../utils/urlHelper';
import resilientCopy from '../utils/clipboard';
import { useShare } from '../hooks/useShare';
const CreateLinkModal = lazy(() => import('../components/CreateLinkModal'));
const EditLinkModal = lazy(() => import('../components/EditLinkModal'));
import LinkSuccessModal from '../components/LinkSuccessModal';
import { cacheLinks, getCachedLinks, getCacheAge } from '../utils/offlineCache';
import { getEffectiveTier } from '../utils/subscriptionUtils';
import { useScrollLock } from '../hooks/useScrollLock';
import BadgeTooltip from '../components/ui/BadgeTooltip';
import { useQrWorker } from '../hooks/useQrWorker';
import { exportQrCode } from '../utils/qrExport';
import { DashboardSkeleton } from '../components/ui/Skeletons';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  userQueryKey,
  getCachedQuery,
  getInflightQuery,
  setCachedQuery,
  registerSoftRefreshHandler,
} from '../utils/queryCache';
import { prefetchLinkAnalytics } from '../utils/prefetch';

const VIRTUAL_SCROLL_THRESHOLD = 30; // Only virtualize when list exceeds this count

// Custom hook isolating TanStack Virtualizer for virtualized link rendering
const useVirtualLinkList = (count, scrollRef, enabled) => {
  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef]);
  const estimateSize = useCallback(() => 200, []);

  // eslint-disable-next-line react-hooks/incompatible-library
  return useVirtualizer({
    count: enabled ? count : 0,
    getScrollElement,
    estimateSize,
    overscan: 5,
    enabled,
  });
};

const UserDashboard = () => {
  const { user, isAuthChecking, setUser } = useAuth();
  const userId = user?._id || user?.id;
  const initialPage1Cache = getCachedQuery(userQueryKey(userId, 'links:p1:l10'), { persist: true })?.data;
  const confirm = useConfirm();
  const [links, setLinks] = useState(() =>
    Array.isArray(initialPage1Cache?.urls) ? initialPage1Cache.urls : []
  );
  const [isLoading, setIsLoading] = useState(() => !Array.isArray(initialPage1Cache?.urls));
  const [error, setError] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [copiedId, setCopiedId] = useState(null);
  const [qrModalLink, setQrModalLink] = useState(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [editingLink, setEditingLink] = useState(null);
  const [createdLink, setCreatedLink] = useState(null);
  const [ownerBanned, setOwnerBanned] = useState(() => Boolean(initialPage1Cache?.ownerBanned));
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(() => initialPage1Cache?.pages || 1);
  const [showAll, setShowAll] = useState(false);
  const [totalLinks, setTotalLinks] = useState(
    () => initialPage1Cache?.total || initialPage1Cache?.urls?.length || 0
  );
  const [expandedLinkId, setExpandedLinkId] = useState(null);

  // Scroll Lock for QR Modal
  useScrollLock(!!qrModalLink);
  const { exportToPng } = useQrWorker();
  const { share } = useShare();

  // Filter links locally by search term
  const filteredLinks = useMemo(() => {
    if (!searchTerm.trim()) return links;
    const lowerSearch = searchTerm.toLowerCase();
    return links.filter(
      (link) =>
        link.originalUrl.toLowerCase().includes(lowerSearch) ||
        link.shortId.toLowerCase().includes(lowerSearch) ||
        (link.customAlias && link.customAlias.toLowerCase().includes(lowerSearch)) ||
        (link.title && link.title.toLowerCase().includes(lowerSearch))
    );
  }, [links, searchTerm]);

  // Virtual scrolling refs and setup
  const scrollContainerRef = useRef(null);
  const useVirtual = showAll && filteredLinks.length > VIRTUAL_SCROLL_THRESHOLD;

  const virtualizer = useVirtualLinkList(
    filteredLinks.length,
    scrollContainerRef,
    useVirtual
  );

  // Scroll to top when search term changes (prevents blank screen in virtual list)
  useEffect(() => {
    if (useVirtual && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [searchTerm, useVirtual]);

  const abortControllerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (abortControllerRef.current) abortControllerRef.current.abort();
    };
  }, []);

  const fetchLinks = async (pageNum = 1, loadAll = false, { force = false } = {}) => {
    const limit = loadAll ? 1000 : 10; // Load up to 1000 when showing all
    const cacheKey = userQueryKey(userId, `links:p${pageNum}:l${limit}`);
    const persistKey = pageNum === 1 && !loadAll;

    // SWR hydration: show cached page immediately with 0ms skeleton flash
    let hasCachedForKey = false;
    if (!force && cacheKey) {
      const cached = getCachedQuery(cacheKey, { persist: persistKey });
      if (cached?.data && Array.isArray(cached.data.urls)) {
        hasCachedForKey = true;
        setLinks(cached.data.urls);
        setTotalPages(cached.data.pages || 1);
        setTotalLinks(cached.data.total || cached.data.urls.length);
        setOwnerBanned(Boolean(cached.data.ownerBanned));
        setIsLoading(false);
        if (!cached.stale && Date.now() - cached.updatedAt < 15_000) {
          setIsRefreshing(false);
          return true;
        }
      }
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = new AbortController();

    // Only set loading to true if we don't have links yet, to avoid flickering
    // if we're just paginating or refreshing
    if (links.length === 0 && !hasCachedForKey && !isRefreshing) {
      setIsLoading(true);
    }

    try {
      setError(null);
      const inflight = !force ? getInflightQuery(cacheKey) : null;
      const data = inflight
        ? await inflight
        : (
            await api.get(`/url/my-links?page=${pageNum}&limit=${limit}`, {
              signal: abortControllerRef.current.signal,
            })
          ).data;
      if (abortControllerRef.current.signal.aborted) return false;
      setLinks(data.urls);
      setTotalPages(data.pages);
      setTotalLinks(data.total || data.urls.length);
      setOwnerBanned(data.ownerBanned || false);
      if (cacheKey) {
        setCachedQuery(cacheKey, data, { persist: persistKey });
      }
      // Cache the links for offline use (only cache first page for now or strategy needs update)
      if (pageNum === 1 && !loadAll) cacheLinks(data.urls);
      
      setIsLoading(false);
      setIsRefreshing(false);
      return true;
    } catch (error) {
      // If the request was aborted, exit immediately WITHOUT turning off the loading state.
      // This fixes the React Strict Mode double-invoke bug where the aborted request prematurely
      // cleared the loading state before the active request finished.
      if (error?.name === 'CanceledError' || error?.name === 'AbortError' || error?.code === 'ERR_CANCELED') return false;
      console.error(error);

      // If offline, try to load from cache
      if (!navigator.onLine) {
        if (hasCachedForKey) {
          setIsLoading(false);
          setIsRefreshing(false);
          return false;
        }
        const cached = getCachedLinks();
        if (cached && cached.links.length > 0) {
          setLinks(cached.links);
          showToast.info(
            'Showing cached data (last updated ' + getCacheAge() + ')',
            'Offline Mode'
          );
        } else {
          setError("You're offline and no cached data is available.");
        }
      } else {
        setError('Failed to load your links. Please check your connection.');
        handleApiError(error, 'Failed to load links');
      }
      
      setIsLoading(false);
      setIsRefreshing(false);
      return false;
    }
  };

  // Register smooth in-place pull-to-refresh handler
  useEffect(() => {
    return registerSoftRefreshHandler(() => fetchLinks(showAll ? 1 : page, showAll, { force: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-register when current page/mode changes
  }, [page, showAll, userId]);

  useEffect(() => {
    // Wait for auth check to complete (ensure token is ready)
    // IMPORTANT: If isAuthChecking is true, we simply wait.
    // Even in offline mode, isAuthChecking will eventually become false (after retries fail).
    if (!isAuthChecking) {
      fetchLinks(showAll ? 1 : page, showAll);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchLinks intentionally excluded: it closes over volatile state (links.length, isRefreshing); adding it would refetch on every list mutation. This effect must run only on page/showAll/auth changes.
  }, [page, showAll, isAuthChecking]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    const ok = await fetchLinks(showAll ? 1 : page, showAll, { force: true });
    if (ok) {
      showToast.success('Links refreshed', 'Updated');
    }
  };

  const recentAddedIdsRef = useRef(new Set());

  // Optimistically and reactively apply new link to dashboard state
  const applyNewLink = useCallback((newLink) => {
    if (!newLink?._id) return;
    if (recentAddedIdsRef.current.has(newLink._id)) return;
    recentAddedIdsRef.current.add(newLink._id);
    if (recentAddedIdsRef.current.size > 100) {
      recentAddedIdsRef.current.clear();
    }

    setLinks((prev) => {
      if (prev.some((l) => l._id === newLink._id)) return prev;
      return [newLink, ...prev];
    });
    setTotalLinks((prev) => prev + 1);
    setSearchTerm('');
    setPage(1);

    // Sync usage stats with AuthContext
    setUser((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        linkUsage: {
          ...prev.linkUsage,
          count: (prev.linkUsage?.count || 0) + 1,
          hardCount: (prev.linkUsage?.hardCount || 0) + 1,
        },
      };
    });

    // Update offline cache for page 1
    const cached = getCachedLinks();
    if (cached && Array.isArray(cached.links)) {
      if (!cached.links.some((l) => l._id === newLink._id)) {
        cacheLinks([newLink, ...cached.links]);
      }
    }
  }, [setUser]);

  // Listen for global link:created events (e.g. from sidebar CreateLinkModal in DashboardLayout)
  useEffect(() => {
    const handleLinkCreatedEvent = (e) => {
      const newLink = e.detail;
      if (newLink) {
        applyNewLink(newLink);
      }
    };

    window.addEventListener('link:created', handleLinkCreatedEvent);
    return () => {
      window.removeEventListener('link:created', handleLinkCreatedEvent);
    };
  }, [applyNewLink]);

  // Handle new link created from local modal
  const handleLinkCreated = (newLink) => {
    applyNewLink(newLink);
    setCreatedLink(newLink);
    // Don't show toast here, the success modal will handle it
  };

  // Handle link updated from edit modal
  const handleLinkUpdated = (updatedLink) => {
    setLinks((prev) => prev.map((link) => (link._id === updatedLink._id ? updatedLink : link)));

    // Update offline cache
    const cached = getCachedLinks();
    if (cached && Array.isArray(cached.links)) {
      cacheLinks(cached.links.map((l) => (l._id === updatedLink._id ? updatedLink : l)));
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('link:updated', { detail: updatedLink }));
    }
    showToast.success('Link has been updated!', 'Changes Saved');
  };

  const handleDelete = async (id) => {
    const confirmed = await confirm({
      title: 'Delete Link?',
      message:
        'This link will be permanently deleted and will no longer redirect. All analytics data will also be removed.',
      confirmText: 'Delete Link',
      variant: 'danger',
    });
    if (!confirmed) return;

    // Optimistic UI removal with per-item snapshot (safe under concurrent deletes)
    const deletedIndex = links.findIndex((link) => link._id === id);
    const deletedItem = deletedIndex >= 0 ? links[deletedIndex] : null;
    const hadPositiveUsage = Boolean(user && user.linkUsage?.count > 0);

    setLinks((prev) => prev.filter((link) => link._id !== id));
    setTotalLinks((prev) => Math.max(0, prev - 1));

    if (hadPositiveUsage) {
      setUser((prev) =>
        prev
          ? {
              ...prev,
              linkUsage: {
                ...prev.linkUsage,
                count: Math.max(0, (prev.linkUsage?.count || 0) - 1),
              },
            }
          : prev
      );
    }

    try {
      await api.delete(`/url/${id}`);

      // Sync offline & SWR page-1 caches
      const cached = getCachedLinks();
      if (cached && Array.isArray(cached.links)) {
        cacheLinks(cached.links.filter((l) => l._id !== id));
      }
      const p1Key = userQueryKey(userId, 'links:p1:l10');
      const p1Cached = getCachedQuery(p1Key, { persist: true })?.data;
      if (p1Cached && Array.isArray(p1Cached.urls)) {
        setCachedQuery(
          p1Key,
          {
            ...p1Cached,
            urls: p1Cached.urls.filter((l) => l._id !== id),
            total: Math.max(0, (p1Cached.total || p1Cached.urls.length) - 1),
          },
          { persist: true }
        );
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('link:deleted', { detail: { id } }));
      }

      showToast.success('Link has been removed', 'Deleted');
    } catch (error) {
      // Roll back ONLY the failed item without clobbering concurrent mutations
      if (deletedItem) {
        setLinks((prev) => {
          if (prev.some((l) => l._id === id)) return prev;
          const next = [...prev];
          const insertAt = Math.min(deletedIndex, next.length);
          next.splice(insertAt, 0, deletedItem);
          return next;
        });
      }
      setTotalLinks((prev) => prev + 1);
      if (hadPositiveUsage) {
        setUser((prev) =>
          prev
            ? {
                ...prev,
                linkUsage: {
                  ...prev.linkUsage,
                  count: (prev.linkUsage?.count || 0) + 1,
                },
              }
            : prev
        );
      }
      console.error(error);
      handleApiError(error, 'Failed to delete link');
    }
  };

  const copyToClipboard = async (shortId) => {
    const shortUrl = getShortUrl(shortId);
    const ok = await resilientCopy(shortUrl, {
      showToast: true,
      toastMessage: 'Link copied to clipboard!',
    });
    if (ok) {
      setCopiedId(shortId);
      setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const totalClicks = useMemo(() => links.reduce((acc, link) => acc + link.clicks, 0), [links]);

  if (isLoading) {
    return <DashboardSkeleton />;
  }

  if (error) {
    return (
      <div className="text-center py-16 glass-dark rounded-2xl border border-red-500/20">
        <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-4 text-red-500">
          <AlertCircle size={32} />
        </div>
        <h3 className="text-lg font-medium text-white">Connection Error</h3>
        <p className="text-gray-400 mt-1 mb-4">{error}</p>
        <button
          onClick={() => {
            setIsLoading(true);
            fetchLinks();
          }}
          className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Owner Banned Warning Banner */}
      {ownerBanned && (
        <div className="bg-orange-500/10 border border-orange-500/30 rounded-xl p-4">
          <div className="flex items-start gap-3">
            <div className="p-2 bg-orange-500/20 rounded-lg shrink-0">
              <Ban className="w-5 h-5 text-orange-400" />
            </div>
            <div>
              <h3 className="text-orange-300 font-semibold">Links Temporarily Disabled</h3>
              <p className="text-orange-200/80 text-sm mt-1">
                Your account has been suspended and your links are currently not redirecting. Please
                contact support if you believe this is an error.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-white">
              My Links{' '}
              <span className="text-purple-400 font-normal text-lg">(@{user?.username})</span>
            </h1>
            <p className="text-gray-400 text-xs sm:text-sm mt-1">
              {links.length} link{links.length !== 1 ? 's' : ''}
              {showAll ? ` (showing all ${totalLinks})` : ''} • {totalClicks} click
              {totalClicks !== 1 ? 's' : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                setShowAll(!showAll);
                setPage(1);
              }}
              className={`flex items-center justify-center gap-2 p-2.5 sm:py-2.5 sm:px-4 rounded-xl font-medium transition-all ${
                showAll
                  ? 'bg-purple-600 hover:bg-purple-500 text-white'
                  : 'bg-gray-700 hover:bg-gray-600 text-white'
              }`}
              title={showAll ? 'Show paginated' : 'View all links'}
            >
              <List className="w-4 h-4" />
              <span className="hidden sm:inline">{showAll ? 'Paginate' : 'View All'}</span>
            </button>
            <button
              onClick={handleRefresh}
              disabled={isRefreshing}
              className="flex items-center justify-center gap-2 bg-gray-700 hover:bg-gray-600 text-white p-2.5 sm:py-2.5 sm:px-4 rounded-xl font-medium transition-all disabled:opacity-50"
              title="Refresh links"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </div>

        {/* Usage Stats */}
        <div
          className="p-4 rounded-xl transition-colors duration-300"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex flex-col sm:flex-row gap-4">
            {/* Links Usage */}
            {/* Links Usage Stats - Active & Monthly */}
            <div className="flex-1 space-y-3">
              {/* Active Links (Concurrent) */}
              <div>
                <div className="flex justify-between items-center mb-1">
                  <span className="text-gray-400 text-xs flex items-center gap-1">
                    Active Links
                    <BadgeTooltip content="Links currently active in your account. Delete links to free up space.">
                      <Info
                        size={16}
                        className="text-blue-400 hover:text-blue-300 transition-colors"
                      />
                    </BadgeTooltip>
                  </span>
                  <span className="text-white text-xs font-medium">
                    {user?.linkUsage?.count || 0}/
                    {getTierConfig(getEffectiveTier(user)).activeLimit === Infinity
                      ? '∞'
                      : getTierConfig(getEffectiveTier(user)).activeLimit}
                  </span>
                </div>
                <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      (user?.linkUsage?.count || 0) /
                        (getTierConfig(getEffectiveTier(user)).activeLimit === Infinity
                          ? 10000
                          : getTierConfig(getEffectiveTier(user)).activeLimit) >=
                      0.9
                        ? 'bg-red-500'
                        : 'bg-blue-500'
                    }`}
                    style={{
                      width: `${getTierConfig(getEffectiveTier(user)).activeLimit === Infinity ? 5 : Math.min(100, ((user?.linkUsage?.count || 0) / getTierConfig(getEffectiveTier(user)).activeLimit) * 100)}%`,
                    }}
                  />
                </div>
              </div>

              {/* Monthly Created (Hard Limit) */}
              <div>
                <div className="flex justify-between items-center mb-1">
                  <span className="text-gray-400 text-xs flex items-center gap-1">
                    Monthly Created
                    <BadgeTooltip content="Total links created this month. Resets on the 1st of each month.">
                      <Info
                        size={16}
                        className="text-purple-400 hover:text-purple-300 transition-colors"
                      />
                    </BadgeTooltip>
                  </span>
                  <span className="text-white text-xs font-medium">
                    {user?.linkUsage?.hardCount || 0}/
                    {getTierConfig(getEffectiveTier(user)).monthlyLimit.toLocaleString()}
                  </span>
                </div>
                <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      (user?.linkUsage?.hardCount || 0) /
                        getTierConfig(getEffectiveTier(user)).monthlyLimit >=
                      0.9
                        ? 'bg-amber-500'
                        : 'bg-indigo-500'
                    }`}
                    style={{
                      width: `${Math.min(100, ((user?.linkUsage?.hardCount || 0) / getTierConfig(getEffectiveTier(user)).monthlyLimit) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Upgrade Button for Free Users */}
            {getEffectiveTier(user) === 'free' && (
              <Link
                to="/pricing"
                className="flex items-center gap-1 px-3 py-1.5 bg-gradient-to-r from-amber-500/20 to-orange-500/20 border border-amber-500/30 hover:from-amber-500/30 hover:to-orange-500/30 text-amber-400 rounded-lg text-xs font-medium transition-all self-center"
              >
                <Sparkles size={12} />
                Upgrade
              </Link>
            )}
          </div>
        </div>

        <button
          onClick={() => setIsCreateModalOpen(true)}
          className="flex items-center justify-center gap-2 text-white py-2.5 px-6 rounded-xl font-bold transition-all hover:scale-105 active:scale-95 w-full sm:w-auto sm:self-start border border-white/10"
          style={{
            background: 'linear-gradient(to right, var(--accent-from), var(--accent-to))',
            boxShadow: '0 8px 20px var(--cta-shadow)',
          }}
        >
          <Plus size={18} />
          <span className="sm:hidden">Create Link</span>
          <span className="hidden sm:inline">Create New Link</span>
        </button>
      </div>

      {/* Search */}
      <div className="w-full">
        <div className="relative w-full sm:max-w-md">
          <Search
            className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400"
            size={16}
          />
          <input
            type="text"
            placeholder="Search links..."
            className="w-full rounded-xl pl-10 pr-4 py-3 text-base transition-all focus:outline-none"
            style={{
              backgroundColor: 'var(--topbar-bg)',
              border: '1px solid var(--input-border)',
              color: 'var(--heading-color)',
            }}
            onFocus={(e) => (e.target.style.borderColor = 'var(--input-focus)')}
            onBlur={(e) => (e.target.style.borderColor = 'var(--input-border)')}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
      </div>

      {/* Links Card View — shared render function used by both virtual and normal paths */}
      {filteredLinks.length === 0 ? (
        <div
          className="rounded-2xl p-12 text-center transition-colors duration-300"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div
            className="w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4"
            style={{ backgroundColor: 'var(--stat-icon-bg)', color: 'var(--stat-icon-color)' }}
          >
            <LinkIcon size={32} />
          </div>
          <p className="font-medium text-lg" style={{ color: 'var(--heading-color)' }}>
            No links found
          </p>
          <p className="text-sm mt-1" style={{ color: 'var(--subtext-color)' }}>
            Create a new link above to get started
          </p>
        </div>
      ) : useVirtual ? (
        /* ── VIRTUAL SCROLLING MODE (View All with many links) ── */
        <div
          ref={scrollContainerRef}
          className="overflow-auto"
          style={{ height: 'calc(100vh - 340px)', minHeight: '400px' }}
          role="list"
          aria-label="Links list"
        >
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const link = filteredLinks[virtualRow.index];
              const isLinkDisabled = link.ownerBanned || !link.isActive;

              // Check expiration status
              const isExpired = link.expiresAt && new Date(link.expiresAt) < new Date();
              const isExpiringSoon =
                link.expiresAt &&
                !isExpired &&
                new Date(link.expiresAt) - new Date() < 24 * 60 * 60 * 1000; // Less than 24h

              // Calculate time remaining for display
              const getExpirationText = () => {
                if (!link.expiresAt) return null;
                if (isExpired) return 'Expired';
                const diff = new Date(link.expiresAt) - new Date();
                const hours = Math.floor(diff / (1000 * 60 * 60));
                const days = Math.floor(hours / 24);
                if (days > 0) return `${days}d left`;
                if (hours > 0) return `${hours}h left`;
                return 'Less than 1h';
              };

              // Check if link is flagged for safety issues
              const isFlagged =
                link.safetyStatus === 'malware' ||
                link.safetyStatus === 'phishing' ||
                link.safetyStatus === 'unwanted';
              const getSafetyLabel = () => {
                switch (link.safetyStatus) {
                  case 'malware':
                    return 'Flagged: Malware Detected';
                  case 'phishing':
                    return 'Flagged: Phishing Detected';
                  case 'unwanted':
                    return 'Flagged: Unwanted Software';
                  default:
                    return 'Flagged';
                }
              };

              return (
                <div
                  key={link._id}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start}px)`,
                    paddingBottom: '16px', // gap between cards
                  }}
                  role="listitem"
                  aria-setsize={filteredLinks.length}
                  aria-posinset={virtualRow.index + 1}
                >
                  <div
                    className={`rounded-2xl transition-colors duration-300 overflow-hidden border ${
                      isFlagged
                        ? 'border-red-500/40 bg-red-500/5'
                        : isLinkDisabled
                          ? 'border-orange-500/30 bg-orange-500/5'
                          : 'hover:bg-white/5'
                    }`}
                    style={
                      !isFlagged && !isLinkDisabled
                        ? { backgroundColor: 'var(--glass-bg)', borderColor: 'var(--glass-border)' }
                        : {}
                    }
                  >
                    {/* Flagged Link Banner */}
                    {isFlagged && (
                      <div className="bg-red-500/10 border-b border-red-500/20 px-5 py-2 flex items-center gap-2">
                        <ShieldAlert size={14} className="text-red-400" />
                        <span className="text-red-300 text-xs font-medium">{getSafetyLabel()}</span>
                        <span className="text-red-400/70 text-xs ml-auto">
                          This link may not redirect until reviewed
                        </span>
                      </div>
                    )}

                    {/* Disabled Banner */}
                    {isLinkDisabled && !isFlagged && (
                      <div className="bg-orange-500/10 border-b border-orange-500/20 px-5 py-2 flex items-center gap-2">
                        <Ban size={14} className="text-orange-400" />
                        <span className="text-orange-300 text-xs font-medium">
                          {link.ownerBanned ? 'Disabled (Account Suspended)' : 'Link Disabled'}
                        </span>
                      </div>
                    )}

                    {/* Main Card Content */}
                    <div className="p-3 sm:p-5">
                      <div className="flex flex-col lg:flex-row lg:items-start gap-3 sm:gap-4">
                        {/* QR Code - Shows custom alias QR if available, otherwise random */}
                        <button
                          onClick={() => setQrModalLink(link)}
                          className={`p-1.5 sm:p-2 rounded-lg sm:rounded-xl shadow-lg transition-transform cursor-pointer self-center lg:self-start shrink-0 ${
                            isLinkDisabled ? 'bg-gray-200 opacity-60' : 'bg-white hover:scale-105'
                          }`}
                          title="Click to view QR code"
                        >
                          <QRCodeSVG
                            value={getShortUrl(link.customAlias || link.shortId)}
                            size={60}
                            level="H"
                            className="sm:w-20 sm:h-20"
                          />
                        </button>

                        {/* Link Info */}
                        <div className="flex-1 min-w-0 space-y-2 sm:space-y-3">
                          {/* Title & Original URL */}
                          <div className="text-center lg:text-left">
                            <h3
                              className={`font-semibold text-base sm:text-lg truncate ${isLinkDisabled ? 'text-gray-400' : 'text-white'}`}
                            >
                              {link.title || 'Untitled Link'}
                            </h3>
                            <p
                              className="text-gray-500 text-xs sm:text-sm truncate"
                              title={link.originalUrl}
                            >
                              → {link.originalUrl}
                            </p>
                          </div>

                          {/* Short Links */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-row gap-2 sm:gap-3">
                            {/* Custom Alias - Show First if exists */}
                            {link.customAlias && (
                              <div
                                className={`flex items-center gap-1.5 sm:gap-2 rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 ${
                                  isLinkDisabled
                                    ? 'bg-gray-800/30 border border-gray-700/30'
                                    : 'bg-gradient-to-r from-purple-500/10 to-pink-500/10 border border-purple-500/20'
                                }`}
                              >
                                <Sparkles
                                  size={12}
                                  className={`sm:w-[14px] sm:h-[14px] ${
                                    isLinkDisabled
                                      ? 'text-gray-500 shrink-0'
                                      : 'text-purple-400 shrink-0'
                                  }`}
                                />
                                <span
                                  className={`font-mono text-xs sm:text-sm truncate ${
                                    isLinkDisabled
                                      ? 'text-gray-500 cursor-not-allowed'
                                      : 'text-purple-400 cursor-pointer hover:underline'
                                  }`}
                                  onClick={() =>
                                    !isLinkDisabled && copyToClipboard(link.customAlias)
                                  }
                                  title={isLinkDisabled ? 'Link is disabled' : 'Click to copy'}
                                >
                                  /{link.customAlias}
                                </span>
                                <button
                                  onClick={() =>
                                    !isLinkDisabled && copyToClipboard(link.customAlias)
                                  }
                                  className={`p-0.5 sm:p-1 rounded transition-colors shrink-0 ${
                                    isLinkDisabled
                                      ? 'text-gray-600 cursor-not-allowed'
                                      : 'hover:bg-purple-500/20'
                                  }`}
                                  title={isLinkDisabled ? 'Link is disabled' : 'Copy custom link'}
                                  disabled={isLinkDisabled}
                                >
                                  {copiedId === link.customAlias ? (
                                    <Check
                                      size={12}
                                      className="sm:w-[14px] sm:h-[14px] text-green-400"
                                    />
                                  ) : (
                                    <Copy
                                      size={12}
                                      className={`sm:w-[14px] sm:h-[14px] ${isLinkDisabled ? 'text-gray-600' : 'text-purple-400'}`}
                                    />
                                  )}
                                </button>
                                {!isLinkDisabled && (
                                  <a
                                    href={getShortUrl(link.customAlias)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="p-0.5 sm:p-1 hover:bg-purple-500/20 rounded transition-colors shrink-0"
                                    title="Open custom link"
                                  >
                                    <ExternalLink
                                      size={12}
                                      className="sm:w-[14px] sm:h-[14px] text-purple-400"
                                    />
                                  </a>
                                )}
                              </div>
                            )}

                            {/* Random Short ID */}
                            <div
                              className={`flex items-center gap-1.5 sm:gap-2 rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 ${
                                isLinkDisabled
                                  ? 'bg-gray-800/30 border border-gray-700/30'
                                  : 'bg-gray-800/50 border border-gray-700/50'
                              }`}
                            >
                              <LinkIcon
                                size={12}
                                className={`sm:w-[14px] sm:h-[14px] ${
                                  isLinkDisabled
                                    ? 'text-gray-500 shrink-0'
                                    : 'text-blue-400 shrink-0'
                                }`}
                              />
                              <span
                                className={`font-mono text-xs sm:text-sm truncate ${
                                  isLinkDisabled
                                    ? 'text-gray-500 cursor-not-allowed'
                                    : 'text-blue-400 cursor-pointer hover:underline'
                                }`}
                                onClick={() => !isLinkDisabled && copyToClipboard(link.shortId)}
                                title={isLinkDisabled ? 'Link is disabled' : 'Click to copy'}
                              >
                                /{link.shortId}
                              </span>
                              <button
                                onClick={() => !isLinkDisabled && copyToClipboard(link.shortId)}
                                className={`p-0.5 sm:p-1 rounded transition-colors shrink-0 ${
                                  isLinkDisabled
                                    ? 'text-gray-600 cursor-not-allowed'
                                    : 'hover:bg-blue-500/20'
                                }`}
                                title={isLinkDisabled ? 'Link is disabled' : 'Copy random link'}
                                disabled={isLinkDisabled}
                              >
                                {copiedId === link.shortId ? (
                                  <Check
                                    size={12}
                                    className="sm:w-[14px] sm:h-[14px] text-green-400"
                                  />
                                ) : (
                                  <Copy
                                    size={12}
                                    className={`sm:w-[14px] sm:h-[14px] ${isLinkDisabled ? 'text-gray-600' : 'text-blue-400'}`}
                                  />
                                )}
                              </button>
                              {!isLinkDisabled && (
                                <a
                                  href={getShortUrl(link.shortId)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="p-0.5 sm:p-1 hover:bg-blue-500/20 rounded transition-colors shrink-0"
                                  title="Open random link"
                                >
                                  <ExternalLink
                                    size={12}
                                    className="sm:w-[14px] sm:h-[14px] text-blue-400"
                                  />
                                </a>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Feature Badges - Horizontal wrap layout */}
                        <div className="flex flex-wrap items-center justify-center lg:justify-end gap-2 mt-2 sm:mt-0">
                          {/* Click Count */}
                          <BadgeTooltip content={`${link.clicks} total clicks on this link`}>
                            <div
                              className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 cursor-default ${
                                isLinkDisabled
                                  ? 'bg-gray-800/30 border border-gray-700/30'
                                  : 'bg-purple-500/10 border border-purple-500/20'
                              }`}
                            >
                              <BarChart2
                                size={14}
                                className={isLinkDisabled ? 'text-gray-500' : 'text-purple-400'}
                              />
                              <span
                                className={`font-medium text-xs ${isLinkDisabled ? 'text-gray-500' : 'text-purple-400'}`}
                              >
                                {link.clicks}
                              </span>
                            </div>
                          </BadgeTooltip>

                          {/* Expiration Badge */}
                          {link.expiresAt && (
                            <BadgeTooltip
                              content={
                                isExpired
                                  ? `Expired on ${new Date(link.expiresAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`
                                  : `Expires ${new Date(link.expiresAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`
                              }
                            >
                              <div
                                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 cursor-default ${
                                  isExpired
                                    ? 'bg-red-500/10 border border-red-500/20'
                                    : isExpiringSoon
                                      ? 'bg-amber-500/10 border border-amber-500/20'
                                      : 'bg-gray-800/30 border border-gray-700/30'
                                }`}
                              >
                                <Clock
                                  size={14}
                                  className={
                                    isExpired
                                      ? 'text-red-400'
                                      : isExpiringSoon
                                        ? 'text-amber-400'
                                        : 'text-gray-400'
                                  }
                                />
                                <span
                                  className={`font-medium text-xs hidden sm:inline ${
                                    isExpired
                                      ? 'text-red-400'
                                      : isExpiringSoon
                                        ? 'text-amber-400'
                                        : 'text-gray-400'
                                  }`}
                                >
                                  {getExpirationText()}
                                </span>
                              </div>
                            </BadgeTooltip>
                          )}

                          {/* Password Protection Badge */}
                          {link.isPasswordProtected && (
                            <BadgeTooltip content="This link requires a password to access">
                              <div className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 bg-purple-500/10 border border-purple-500/20 cursor-default">
                                <Lock size={14} className="text-purple-400" />
                                <span className="font-medium text-xs text-purple-400 hidden sm:inline">
                                  Protected
                                </span>
                              </div>
                            </BadgeTooltip>
                          )}

                          {/* Device Targeting Badge */}
                          {link.deviceRedirects?.enabled &&
                            link.deviceRedirects?.rules?.length > 0 && (
                              <BadgeTooltip
                                content={`${link.deviceRedirects.rules.length} device rule${link.deviceRedirects.rules.length > 1 ? 's' : ''} configured`}
                              >
                                <div className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 bg-cyan-500/10 border border-cyan-500/20 cursor-default">
                                  <Target size={14} className="text-cyan-400" />
                                  <span className="font-medium text-xs text-cyan-400 hidden sm:inline">
                                    {link.deviceRedirects.rules.length}
                                  </span>
                                </div>
                              </BadgeTooltip>
                            )}

                          {/* Time Routing Badge */}
                          {link.timeRedirects?.enabled && link.timeRedirects?.rules?.length > 0 && (
                            <BadgeTooltip
                              content={`${link.timeRedirects.rules.length} time schedule${link.timeRedirects.rules.length > 1 ? 's' : ''} configured`}
                            >
                              <div className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 bg-violet-500/10 border border-violet-500/20 cursor-default">
                                <Timer size={14} className="text-violet-400" />
                                <span className="font-medium text-xs text-violet-400 hidden sm:inline">
                                  {link.timeRedirects.rules.length}
                                </span>
                              </div>
                            </BadgeTooltip>
                          )}

                          {/* Schedule Activation Badge */}
                          {link.activeStartTime && (
                            <BadgeTooltip
                              content={
                                new Date(link.activeStartTime) > new Date()
                                  ? `Link will activate on ${new Date(link.activeStartTime).toLocaleString()}`
                                  : `Link became active on ${new Date(link.activeStartTime).toLocaleString()}`
                              }
                            >
                              <div
                                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 cursor-default ${
                                  new Date(link.activeStartTime) > new Date()
                                    ? 'bg-amber-500/10 border border-amber-500/20'
                                    : 'bg-emerald-500/10 border border-emerald-500/20'
                                }`}
                              >
                                <CalendarClock
                                  size={14}
                                  className={
                                    new Date(link.activeStartTime) > new Date()
                                      ? 'text-amber-400'
                                      : 'text-emerald-400'
                                  }
                                />
                                {/* Desktop: Show "Until date" or "Since date" */}
                                <span
                                  className={`hidden sm:inline text-xs font-medium ${
                                    new Date(link.activeStartTime) > new Date()
                                      ? 'text-amber-400'
                                      : 'text-emerald-400'
                                  }`}
                                >
                                  {new Date(link.activeStartTime) > new Date()
                                    ? 'Until '
                                    : 'Since '}
                                  {new Date(link.activeStartTime).toLocaleDateString('en-US', {
                                    month: 'short',
                                    day: 'numeric',
                                  })}
                                  {', '}
                                  {new Date(link.activeStartTime).toLocaleTimeString('en-US', {
                                    hour: 'numeric',
                                    minute: '2-digit',
                                  })}
                                </span>
                              </div>
                            </BadgeTooltip>
                          )}

                          {/* Date */}
                          <span className="text-gray-500 text-xs ml-1">
                            {formatDate(link.createdAt)}
                          </span>
                        </div>
                      </div>

                      {/* Actions Bar */}
                      <div
                        className="flex items-center justify-between mt-3 sm:mt-4 pt-3 sm:pt-4 border-t"
                        style={{ borderTopColor: 'var(--divider-color)' }}
                      >
                        <div className="flex items-center gap-0.5 sm:gap-1">
                          <button
                            onClick={() => setEditingLink(link)}
                            className="flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 text-gray-400 hover:text-purple-400 hover:bg-purple-500/10 rounded-lg transition-colors text-xs sm:text-sm"
                            title="Edit link"
                          >
                            <Edit3 size={14} className="sm:w-4 sm:h-4" />
                            <span className="hidden sm:inline">Edit</span>
                          </button>
                          <Link
                            to={`/dashboard/analytics/${link.shortId}`}
                            viewTransition
                            onMouseEnter={() => prefetchLinkAnalytics(link.shortId, userId)}
                            onFocus={() => prefetchLinkAnalytics(link.shortId, userId)}
                            className="flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 text-gray-400 hover:text-blue-400 hover:bg-blue-500/10 rounded-lg transition-colors text-xs sm:text-sm"
                            title="View analytics"
                          >
                            <BarChart2 size={14} className="sm:w-4 sm:h-4" />
                            <span className="hidden sm:inline">Analytics</span>
                          </Link>
                          <button
                            onClick={() => setQrModalLink(link)}
                            className="flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 text-gray-400 hover:text-green-400 hover:bg-green-500/10 rounded-lg transition-colors text-xs sm:text-sm"
                            title="View QR codes"
                          >
                            <QrCode size={14} className="sm:w-4 sm:h-4" />
                            <span className="hidden sm:inline">QR</span>
                          </button>
                          <button
                            onClick={() =>
                              setExpandedLinkId(expandedLinkId === link._id ? null : link._id)
                            }
                            className={`flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 rounded-lg transition-colors text-xs sm:text-sm ${
                              expandedLinkId === link._id
                                ? 'text-cyan-400 bg-cyan-500/10'
                                : 'text-gray-400 hover:text-cyan-400 hover:bg-cyan-500/10'
                            }`}
                            title="View details"
                          >
                            <Eye size={14} className="sm:w-4 sm:h-4" />
                            <span className="hidden sm:inline">Details</span>
                            <ChevronDown
                              size={12}
                              className={`transition-transform duration-200 ${expandedLinkId === link._id ? 'rotate-180' : ''}`}
                            />
                          </button>
                        </div>
                        <button
                          onClick={() => handleDelete(link._id)}
                          className="flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 text-gray-400 hover:text-red-400 hover:bg-red-500/10 rounded-lg transition-colors text-xs sm:text-sm"
                          title="Delete link"
                        >
                          <Trash2 size={14} className="sm:w-4 sm:h-4" />
                          <span className="hidden sm:inline">Delete</span>
                        </button>
                      </div>

                      {/* Expandable Details Panel */}
                      {expandedLinkId === link._id && (
                        <div className="mt-3 pt-3 border-t border-gray-700/50 animate-in slide-in-from-top-2 duration-200">
                          {/* Quick Actions Row - Icon only on mobile */}
                          <div className="flex gap-1.5 sm:gap-2 mb-3">
                            <button
                              onClick={() => copyToClipboard(link.customAlias || link.shortId)}
                              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2 bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 rounded-lg text-[10px] sm:text-xs font-medium transition-colors"
                            >
                              {copiedId === (link.customAlias || link.shortId) ? (
                                <Check size={12} />
                              ) : (
                                <Copy size={12} />
                              )}
                              <span className="hidden xs:inline sm:inline">
                                {copiedId === (link.customAlias || link.shortId)
                                  ? 'Copied!'
                                  : 'Copy'}
                              </span>
                            </button>
                            <a
                              href={getShortUrl(link.customAlias || link.shortId)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2 bg-green-500/10 hover:bg-green-500/20 text-green-400 rounded-lg text-[10px] sm:text-xs font-medium transition-colors"
                            >
                              <ExternalLink size={12} />
                              <span className="hidden xs:inline sm:inline">Short</span>
                            </a>
                            <a
                              href={sanitizeHref(link.originalUrl)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2 bg-gray-700/50 hover:bg-gray-700 text-gray-300 rounded-lg text-[10px] sm:text-xs font-medium transition-colors"
                            >
                              <ExternalLink size={12} />
                              <span className="hidden xs:inline sm:inline">Original</span>
                            </a>
                          </div>

                          {/* Destination URL - Compact on mobile */}
                          <div className="bg-gray-800/50 rounded-lg p-2 sm:p-3 mb-3">
                            <div className="flex items-center gap-1 text-gray-500 mb-1 text-[10px] sm:text-xs">
                              <LinkIcon size={10} /> Destination
                            </div>
                            <p className="text-blue-400 break-all text-[10px] sm:text-xs leading-relaxed line-clamp-2 sm:line-clamp-3">
                              {link.originalUrl}
                            </p>
                          </div>

                          {/* Details Grid - 3 cols on mobile for compact view */}
                          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 sm:gap-2">
                            {/* Password */}
                            <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                              <Lock size={12} className="mx-auto mb-0.5 text-gray-500" />
                              <div
                                className={`text-[10px] sm:text-xs ${link.isPasswordProtected ? 'text-purple-400' : 'text-gray-600'}`}
                              >
                                {link.isPasswordProtected ? '🔒' : '—'}
                              </div>
                            </div>

                            {/* Expires */}
                            <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                              <Timer size={12} className="mx-auto mb-0.5 text-gray-500" />
                              <div
                                className={`text-[10px] sm:text-xs truncate ${link.expiresAt ? (new Date(link.expiresAt) < new Date() ? 'text-red-400' : 'text-amber-400') : 'text-gray-600'}`}
                              >
                                {link.expiresAt
                                  ? new Date(link.expiresAt).toLocaleDateString('en-US', {
                                      month: 'short',
                                      day: 'numeric',
                                    })
                                  : '—'}
                              </div>
                            </div>

                            {/* Starts */}
                            <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                              <CalendarClock size={12} className="mx-auto mb-0.5 text-gray-500" />
                              <div
                                className={`text-[10px] sm:text-xs truncate ${link.activeStartTime ? 'text-blue-400' : 'text-gray-600'}`}
                              >
                                {link.activeStartTime
                                  ? new Date(link.activeStartTime).toLocaleDateString('en-US', {
                                      month: 'short',
                                      day: 'numeric',
                                    })
                                  : '—'}
                              </div>
                            </div>

                            {/* Devices */}
                            <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                              <Smartphone size={12} className="mx-auto mb-0.5 text-gray-500" />
                              <div
                                className={`text-[10px] sm:text-xs ${link.deviceRedirects?.enabled ? 'text-cyan-400' : 'text-gray-600'}`}
                              >
                                {link.deviceRedirects?.enabled
                                  ? link.deviceRedirects.rules?.length || 0
                                  : '—'}
                              </div>
                            </div>

                            {/* Time Rules */}
                            <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                              <Clock size={12} className="mx-auto mb-0.5 text-gray-500" />
                              <div
                                className={`text-[10px] sm:text-xs ${link.timeRedirects?.enabled ? 'text-indigo-400' : 'text-gray-600'}`}
                              >
                                {link.timeRedirects?.enabled
                                  ? link.timeRedirects.rules?.length || 0
                                  : '—'}
                              </div>
                            </div>

                            {/* Safety */}
                            <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                              <ShieldAlert size={12} className="mx-auto mb-0.5 text-gray-500" />
                              <div
                                className={`text-[10px] sm:text-xs ${
                                  link.safetyStatus === 'safe'
                                    ? 'text-green-400'
                                    : link.safetyStatus === 'malware' ||
                                        link.safetyStatus === 'phishing'
                                      ? 'text-red-400'
                                      : 'text-gray-500'
                                }`}
                              >
                                {link.safetyStatus === 'safe'
                                  ? '✅'
                                  : link.safetyStatus === 'malware' ||
                                      link.safetyStatus === 'phishing' ||
                                      link.safetyStatus === 'unwanted'
                                    ? '⚠️'
                                    : link.safetyStatus === 'pending'
                                      ? '⏳'
                                      : '—'}
                              </div>
                            </div>
                          </div>

                          {/* Device Redirects */}
                          {link.deviceRedirects?.enabled &&
                            link.deviceRedirects.rules?.length > 0 && (
                              <div className="mt-3 pt-3 border-t border-gray-700/30">
                                <div className="text-[10px] sm:text-xs text-gray-500 mb-2 flex items-center gap-1">
                                  <Smartphone size={10} /> Device Targets
                                </div>
                                <div className="space-y-1.5">
                                  {link.deviceRedirects.rules.map((rule, i) => {
                                    // Helper for device styling
                                    const getDeviceStyle = (type) => {
                                      switch (type) {
                                        case 'desktop':
                                          return {
                                            icon: <Monitor size={10} />,
                                            style:
                                              'bg-indigo-500/10 border-indigo-500/20 text-indigo-400',
                                            badge: 'bg-indigo-500/20 text-indigo-300',
                                          };
                                        case 'tablet':
                                          return {
                                            icon: <Tablet size={10} />,
                                            style:
                                              'bg-purple-500/10 border-purple-500/20 text-purple-400',
                                            badge: 'bg-purple-500/20 text-purple-300',
                                          };
                                        case 'android':
                                          return {
                                            icon: <Smartphone size={10} />,
                                            style:
                                              'bg-emerald-500/10 border-emerald-500/20 text-emerald-400',
                                            badge: 'bg-emerald-500/20 text-emerald-300',
                                          };
                                        case 'ios':
                                          return {
                                            icon: <Smartphone size={10} />,
                                            style: 'bg-sky-500/10 border-sky-500/20 text-sky-400',
                                            badge: 'bg-sky-500/20 text-sky-300',
                                          };
                                        case 'mobile':
                                        default:
                                          return {
                                            icon: <Smartphone size={10} />,
                                            style:
                                              'bg-blue-500/10 border-blue-500/20 text-blue-400',
                                            badge: 'bg-blue-500/20 text-blue-300',
                                          };
                                      }
                                    };

                                    const { icon, style, badge } = getDeviceStyle(rule.device);

                                    return (
                                      <div
                                        key={i}
                                        className={`flex items-center gap-2 rounded-lg p-1.5 sm:p-2 border ${style}`}
                                      >
                                        <span
                                          className={`flex items-center gap-1 text-[9px] sm:text-[10px] font-bold uppercase ${badge} px-1.5 py-0.5 rounded shrink-0`}
                                        >
                                          {icon}
                                          {rule.device}
                                        </span>
                                        <span className="text-[9px] sm:text-[10px] truncate flex-1 min-w-0 opacity-90">
                                          {rule.url}
                                        </span>
                                        <div className="flex gap-0.5 shrink-0">
                                          <button
                                            onClick={() => {
                                              resilientCopy(rule.url, { showToast: true, toastMessage: 'Copied' });
                                            }}
                                            className="p-1 sm:p-1.5 bg-black/20 hover:bg-black/30 rounded transition-colors"
                                          >
                                            <Copy size={10} className="sm:w-3 sm:h-3" />
                                          </button>
                                          <a
                                            href={sanitizeHref(rule.url)}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="p-1 sm:p-1.5 bg-black/20 hover:bg-black/30 rounded transition-colors"
                                          >
                                            <ExternalLink size={10} className="sm:w-3 sm:h-3" />
                                          </a>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                          {/* Time-Based Redirects */}
                          {link.timeRedirects?.enabled && link.timeRedirects.rules?.length > 0 && (
                            <div className="mt-3 pt-3 border-t border-gray-700/30">
                              <div className="text-[10px] sm:text-xs text-gray-500 mb-2 flex flex-wrap items-center gap-2 justify-between">
                                <span className="flex items-center gap-1">
                                  <Clock size={10} /> Time Targets
                                </span>

                                {/* Timezone Badge with Rich Tooltip */}
                                <BadgeTooltip
                                  content={(() => {
                                    try {
                                      const targetZone = link.timeRedirects.timezone || 'UTC';
                                      const now = new Date();

                                      // 1. Get Offset (e.g., UTC-05:00)
                                      const offsetString = new Intl.DateTimeFormat('en-US', {
                                        timeZone: targetZone,
                                        timeZoneName: 'longOffset',
                                      })
                                        .formatToParts(now)
                                        .find((p) => p.type === 'timeZoneName')?.value;

                                      // 2. Convert User's Midnight to Target Zone
                                      const userMidnight = new Date();
                                      userMidnight.setHours(0, 0, 0, 0);

                                      const targetTimeAtMidnight = new Intl.DateTimeFormat(
                                        'en-US',
                                        {
                                          timeZone: targetZone,
                                          hour: 'numeric',
                                          minute: '2-digit',
                                          hour12: true,
                                        }
                                      ).format(userMidnight);

                                      return (
                                        <div className="text-left w-full space-y-2 py-0.5">
                                          {/* Header: UTC Offset */}
                                          <div className="font-bold text-amber-400 border-b border-gray-600/50 pb-1.5 text-xs">
                                            {offsetString || targetZone}
                                          </div>

                                          {/* Conversion Info */}
                                          <div className="space-y-1">
                                            <div className="text-[10px] text-gray-400 font-medium">
                                              Timezone Alignment:
                                            </div>
                                            <div className="flex items-center justify-between gap-3 text-[10px] bg-gray-900/50 p-1.5 rounded">
                                              <span className="text-gray-400">My 12:00 AM</span>
                                              <span className="text-gray-500">→</span>
                                              <span className="text-white font-mono">
                                                {targetTimeAtMidnight}
                                              </span>
                                            </div>
                                          </div>
                                        </div>
                                      );
                                    } catch {
                                      return 'Invalid Timezone Configuration';
                                    }
                                  })()}
                                >
                                  <div className="flex items-center gap-1 text-amber-300 bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 rounded text-[9px] font-medium shadow-sm cursor-default hover:bg-amber-500/20 transition-colors">
                                    <span className="opacity-70">Zone:</span>{' '}
                                    {link.timeRedirects.timezone || 'UTC'}
                                    <Info size={8} className="ml-0.5 opacity-50" />
                                  </div>
                                </BadgeTooltip>
                              </div>
                              <div className="space-y-1.5">
                                {link.timeRedirects.rules.map((rule, i) => (
                                  <div
                                    key={i}
                                    className="flex items-center gap-2 bg-violet-500/5 rounded-lg p-1.5 sm:p-2 border border-violet-500/10"
                                  >
                                    <span className="text-[9px] sm:text-[10px] font-medium text-violet-200 bg-violet-600/30 border border-violet-500/30 px-1.5 sm:px-2 py-0.5 rounded shrink-0 whitespace-nowrap">
                                      {rule.startTime} - {rule.endTime}
                                    </span>
                                    <span className="text-[9px] sm:text-[10px] text-violet-300 truncate flex-1 min-w-0">
                                      {rule.destination}
                                    </span>
                                    <div className="flex gap-0.5 shrink-0">
                                      <button
                                        onClick={() => {
                                          resilientCopy(rule.destination, { showToast: true, toastMessage: 'Copied' });
                                        }}
                                        className="p-1 sm:p-1.5 bg-violet-500/10 hover:bg-violet-500/20 text-violet-400 rounded transition-colors"
                                      >
                                        <Copy size={10} className="sm:w-3 sm:h-3" />
                                      </button>
                                      <a
                                        href={sanitizeHref(rule.destination)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="p-1 sm:p-1.5 bg-violet-500/10 hover:bg-violet-500/20 text-violet-400 rounded transition-colors"
                                      >
                                        <ExternalLink size={10} className="sm:w-3 sm:h-3" />
                                      </a>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        /* ── NORMAL MODE (Paginated / small list) ── */
        <div className="space-y-4">
          {filteredLinks.map((link) => {
            const isLinkDisabled = link.ownerBanned || !link.isActive;
            const isExpired = link.expiresAt && new Date(link.expiresAt) < new Date();
            const isExpiringSoon =
              link.expiresAt &&
              !isExpired &&
              new Date(link.expiresAt) - new Date() < 24 * 60 * 60 * 1000;
            const getExpirationText = () => {
              if (!link.expiresAt) return null;
              if (isExpired) return 'Expired';
              const diff = new Date(link.expiresAt) - new Date();
              const hours = Math.floor(diff / (1000 * 60 * 60));
              const days = Math.floor(hours / 24);
              if (days > 0) return `${days}d left`;
              if (hours > 0) return `${hours}h left`;
              return 'Less than 1h';
            };
            const isFlagged =
              link.safetyStatus === 'malware' ||
              link.safetyStatus === 'phishing' ||
              link.safetyStatus === 'unwanted';
            const getSafetyLabel = () => {
              switch (link.safetyStatus) {
                case 'malware':
                  return 'Flagged: Malware Detected';
                case 'phishing':
                  return 'Flagged: Phishing Detected';
                case 'unwanted':
                  return 'Flagged: Unwanted Software';
                default:
                  return 'Flagged';
              }
            };

            return (
              <div key={link._id} className="cv-auto">
                <div
                  className={`rounded-2xl transition-colors duration-300 overflow-hidden border ${
                    isFlagged
                      ? 'border-red-500/40 bg-red-500/5'
                      : isLinkDisabled
                        ? 'border-orange-500/30 bg-orange-500/5'
                        : 'hover:bg-white/5'
                  }`}
                  style={
                    !isFlagged && !isLinkDisabled
                      ? { backgroundColor: 'var(--glass-bg)', borderColor: 'var(--glass-border)' }
                      : {}
                  }
                >
                  {isFlagged && (
                    <div className="bg-red-500/10 border-b border-red-500/20 px-5 py-2 flex items-center gap-2">
                      <ShieldAlert size={14} className="text-red-400" />
                      <span className="text-red-300 text-xs font-medium">{getSafetyLabel()}</span>
                      <span className="text-red-400/70 text-xs ml-auto">
                        This link may not redirect until reviewed
                      </span>
                    </div>
                  )}
                  {isLinkDisabled && !isFlagged && (
                    <div className="bg-orange-500/10 border-b border-orange-500/20 px-5 py-2 flex items-center gap-2">
                      <Ban size={14} className="text-orange-400" />
                      <span className="text-orange-300 text-xs font-medium">
                        {link.ownerBanned ? 'Disabled (Account Suspended)' : 'Link Disabled'}
                      </span>
                    </div>
                  )}
                  <div className="p-3 sm:p-5">
                    <div className="flex flex-col lg:flex-row lg:items-start gap-3 sm:gap-4">
                      <button
                        onClick={() => setQrModalLink(link)}
                        className={`p-1.5 sm:p-2 rounded-lg sm:rounded-xl shadow-lg transition-transform cursor-pointer self-center lg:self-start shrink-0 ${isLinkDisabled ? 'bg-gray-200 opacity-60' : 'bg-white hover:scale-105'}`}
                        title="Click to view QR code"
                      >
                        <QRCodeSVG
                          value={getShortUrl(link.customAlias || link.shortId)}
                          size={60}
                          level="H"
                          className="sm:w-20 sm:h-20"
                        />
                      </button>
                      <div className="flex-1 min-w-0 space-y-2 sm:space-y-3">
                        <div className="text-center lg:text-left">
                          <h3
                            className={`font-semibold text-base sm:text-lg truncate ${isLinkDisabled ? 'text-gray-400' : 'text-white'}`}
                          >
                            {link.title || 'Untitled Link'}
                          </h3>
                          <p
                            className="text-gray-500 text-xs sm:text-sm truncate"
                            title={link.originalUrl}
                          >
                            → {link.originalUrl}
                          </p>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-row gap-2 sm:gap-3">
                          {link.customAlias && (
                            <div
                              className={`flex items-center gap-1.5 sm:gap-2 rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 ${isLinkDisabled ? 'bg-gray-800/30 border border-gray-700/30' : 'bg-gradient-to-r from-purple-500/10 to-pink-500/10 border border-purple-500/20'}`}
                            >
                              <Sparkles
                                size={12}
                                className={`sm:w-[14px] sm:h-[14px] ${isLinkDisabled ? 'text-gray-500 shrink-0' : 'text-purple-400 shrink-0'}`}
                              />
                              <span
                                className={`font-mono text-xs sm:text-sm truncate ${isLinkDisabled ? 'text-gray-500 cursor-not-allowed' : 'text-purple-400 cursor-pointer hover:underline'}`}
                                onClick={() => !isLinkDisabled && copyToClipboard(link.customAlias)}
                              >
                                /{link.customAlias}
                              </span>
                              <button
                                onClick={() => !isLinkDisabled && copyToClipboard(link.customAlias)}
                                className={`p-0.5 sm:p-1 rounded transition-colors shrink-0 ${isLinkDisabled ? 'text-gray-600 cursor-not-allowed' : 'hover:bg-purple-500/20'}`}
                                disabled={isLinkDisabled}
                              >
                                {copiedId === link.customAlias ? (
                                  <Check
                                    size={12}
                                    className="sm:w-[14px] sm:h-[14px] text-green-400"
                                  />
                                ) : (
                                  <Copy
                                    size={12}
                                    className={`sm:w-[14px] sm:h-[14px] ${isLinkDisabled ? 'text-gray-600' : 'text-purple-400'}`}
                                  />
                                )}
                              </button>
                              {!isLinkDisabled && (
                                <a
                                  href={getShortUrl(link.customAlias)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="p-0.5 sm:p-1 hover:bg-purple-500/20 rounded transition-colors shrink-0"
                                >
                                  <ExternalLink
                                    size={12}
                                    className="sm:w-[14px] sm:h-[14px] text-purple-400"
                                  />
                                </a>
                              )}
                            </div>
                          )}
                          <div
                            className={`flex items-center gap-1.5 sm:gap-2 rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 ${isLinkDisabled ? 'bg-gray-800/30 border border-gray-700/30' : 'bg-gray-800/50 border border-gray-700/50'}`}
                          >
                            <LinkIcon
                              size={12}
                              className={`sm:w-[14px] sm:h-[14px] ${isLinkDisabled ? 'text-gray-500 shrink-0' : 'text-blue-400 shrink-0'}`}
                            />
                            <span
                              className={`font-mono text-xs sm:text-sm truncate ${isLinkDisabled ? 'text-gray-500 cursor-not-allowed' : 'text-blue-400 cursor-pointer hover:underline'}`}
                              onClick={() => !isLinkDisabled && copyToClipboard(link.shortId)}
                            >
                              /{link.shortId}
                            </span>
                            <button
                              onClick={() => !isLinkDisabled && copyToClipboard(link.shortId)}
                              className={`p-0.5 sm:p-1 rounded transition-colors shrink-0 ${isLinkDisabled ? 'text-gray-600 cursor-not-allowed' : 'hover:bg-blue-500/20'}`}
                              disabled={isLinkDisabled}
                            >
                              {copiedId === link.shortId ? (
                                <Check
                                  size={12}
                                  className="sm:w-[14px] sm:h-[14px] text-green-400"
                                />
                              ) : (
                                <Copy
                                  size={12}
                                  className={`sm:w-[14px] sm:h-[14px] ${isLinkDisabled ? 'text-gray-600' : 'text-blue-400'}`}
                                />
                              )}
                            </button>
                            {!isLinkDisabled && (
                              <a
                                href={getShortUrl(link.shortId)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-0.5 sm:p-1 hover:bg-blue-500/20 rounded transition-colors shrink-0"
                              >
                                <ExternalLink
                                  size={12}
                                  className="sm:w-[14px] sm:h-[14px] text-blue-400"
                                />
                              </a>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-center lg:justify-end gap-2 mt-2 sm:mt-0">
                        <BadgeTooltip content={`${link.clicks} total clicks on this link`}>
                          <div
                            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 cursor-default ${isLinkDisabled ? 'bg-gray-800/30 border border-gray-700/30' : 'bg-purple-500/10 border border-purple-500/20'}`}
                          >
                            <BarChart2
                              size={14}
                              className={isLinkDisabled ? 'text-gray-500' : 'text-purple-400'}
                            />
                            <span
                              className={`font-medium text-xs ${isLinkDisabled ? 'text-gray-500' : 'text-purple-400'}`}
                            >
                              {link.clicks}
                            </span>
                          </div>
                        </BadgeTooltip>
                        {link.expiresAt && (
                          <BadgeTooltip
                            content={
                              isExpired
                                ? `Expired on ${new Date(link.expiresAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`
                                : `Expires ${new Date(link.expiresAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`
                            }
                          >
                            <div
                              className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 cursor-default ${isExpired ? 'bg-red-500/10 border border-red-500/20' : isExpiringSoon ? 'bg-amber-500/10 border border-amber-500/20' : 'bg-gray-800/30 border border-gray-700/30'}`}
                            >
                              <Clock
                                size={14}
                                className={
                                  isExpired
                                    ? 'text-red-400'
                                    : isExpiringSoon
                                      ? 'text-amber-400'
                                      : 'text-gray-400'
                                }
                              />
                              <span
                                className={`font-medium text-xs hidden sm:inline ${isExpired ? 'text-red-400' : isExpiringSoon ? 'text-amber-400' : 'text-gray-400'}`}
                              >
                                {getExpirationText()}
                              </span>
                            </div>
                          </BadgeTooltip>
                        )}
                        {link.isPasswordProtected && (
                          <BadgeTooltip content="This link requires a password to access">
                            <div className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 bg-purple-500/10 border border-purple-500/20 cursor-default">
                              <Lock size={14} className="text-purple-400" />
                              <span className="font-medium text-xs text-purple-400 hidden sm:inline">
                                Protected
                              </span>
                            </div>
                          </BadgeTooltip>
                        )}
                        {link.deviceRedirects?.enabled &&
                          link.deviceRedirects?.rules?.length > 0 && (
                            <BadgeTooltip
                              content={`${link.deviceRedirects.rules.length} device rule${link.deviceRedirects.rules.length > 1 ? 's' : ''} configured`}
                            >
                              <div className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 bg-cyan-500/10 border border-cyan-500/20 cursor-default">
                                <Target size={14} className="text-cyan-400" />
                                <span className="font-medium text-xs text-cyan-400 hidden sm:inline">
                                  {link.deviceRedirects.rules.length}
                                </span>
                              </div>
                            </BadgeTooltip>
                          )}
                        {link.timeRedirects?.enabled && link.timeRedirects?.rules?.length > 0 && (
                          <BadgeTooltip
                            content={`${link.timeRedirects.rules.length} time schedule${link.timeRedirects.rules.length > 1 ? 's' : ''} configured`}
                          >
                            <div className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 bg-violet-500/10 border border-violet-500/20 cursor-default">
                              <Timer size={14} className="text-violet-400" />
                              <span className="font-medium text-xs text-violet-400 hidden sm:inline">
                                {link.timeRedirects.rules.length}
                              </span>
                            </div>
                          </BadgeTooltip>
                        )}
                        {link.activeStartTime && (
                          <BadgeTooltip
                            content={
                              new Date(link.activeStartTime) > new Date()
                                ? `Link will activate on ${new Date(link.activeStartTime).toLocaleString()}`
                                : `Link became active on ${new Date(link.activeStartTime).toLocaleString()}`
                            }
                          >
                            <div
                              className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 cursor-default ${new Date(link.activeStartTime) > new Date() ? 'bg-amber-500/10 border border-amber-500/20' : 'bg-emerald-500/10 border border-emerald-500/20'}`}
                            >
                              <CalendarClock
                                size={14}
                                className={
                                  new Date(link.activeStartTime) > new Date()
                                    ? 'text-amber-400'
                                    : 'text-emerald-400'
                                }
                              />
                            </div>
                          </BadgeTooltip>
                        )}
                        <span className="text-gray-500 text-xs ml-1">
                          {formatDate(link.createdAt)}
                        </span>
                      </div>
                    </div>
                    {/* Actions Bar */}
                    <div
                      className="flex items-center justify-between mt-3 sm:mt-4 pt-3 sm:pt-4 border-t"
                      style={{ borderTopColor: 'var(--divider-color)' }}
                    >
                      <div className="flex items-center gap-0.5 sm:gap-1">
                        <button
                          onClick={() => setEditingLink(link)}
                          className="flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 text-gray-400 hover:text-purple-400 hover:bg-purple-500/10 rounded-lg transition-colors text-xs sm:text-sm"
                          title="Edit link"
                        >
                          <Edit3 size={14} className="sm:w-4 sm:h-4" />
                          <span className="hidden sm:inline">Edit</span>
                        </button>
                        <Link
                          to={`/dashboard/analytics/${link.shortId}`}
                          viewTransition
                          onMouseEnter={() => prefetchLinkAnalytics(link.shortId, userId)}
                          onFocus={() => prefetchLinkAnalytics(link.shortId, userId)}
                          className="flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 text-gray-400 hover:text-blue-400 hover:bg-blue-500/10 rounded-lg transition-colors text-xs sm:text-sm"
                          title="View analytics"
                        >
                          <BarChart2 size={14} className="sm:w-4 sm:h-4" />
                          <span className="hidden sm:inline">Analytics</span>
                        </Link>
                        <button
                          onClick={() => setQrModalLink(link)}
                          className="flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 text-gray-400 hover:text-green-400 hover:bg-green-500/10 rounded-lg transition-colors text-xs sm:text-sm"
                          title="View QR codes"
                        >
                          <QrCode size={14} className="sm:w-4 sm:h-4" />
                          <span className="hidden sm:inline">QR</span>
                        </button>
                        <button
                          onClick={() =>
                            setExpandedLinkId(expandedLinkId === link._id ? null : link._id)
                          }
                          className={`flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 rounded-lg transition-colors text-xs sm:text-sm ${expandedLinkId === link._id ? 'text-cyan-400 bg-cyan-500/10' : 'text-gray-400 hover:text-cyan-400 hover:bg-cyan-500/10'}`}
                          title="View details"
                        >
                          <Eye size={14} className="sm:w-4 sm:h-4" />
                          <span className="hidden sm:inline">Details</span>
                          <ChevronDown
                            size={12}
                            className={`transition-transform duration-200 ${expandedLinkId === link._id ? 'rotate-180' : ''}`}
                          />
                        </button>
                      </div>
                      <button
                        onClick={() => handleDelete(link._id)}
                        className="flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 text-gray-400 hover:text-red-400 hover:bg-red-500/10 rounded-lg transition-colors text-xs sm:text-sm"
                        title="Delete link"
                      >
                        <Trash2 size={14} className="sm:w-4 sm:h-4" />
                        <span className="hidden sm:inline">Delete</span>
                      </button>
                    </div>

                    {/* Expandable Details Panel */}
                    {expandedLinkId === link._id && (
                      <div className="mt-3 pt-3 border-t border-gray-700/50 animate-in slide-in-from-top-2 duration-200">
                        <div className="flex gap-1.5 sm:gap-2 mb-3">
                          <button
                            onClick={() => copyToClipboard(link.customAlias || link.shortId)}
                            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2 bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 rounded-lg text-[10px] sm:text-xs font-medium transition-colors"
                          >
                            {copiedId === (link.customAlias || link.shortId) ? (
                              <Check size={12} />
                            ) : (
                              <Copy size={12} />
                            )}
                            <span className="hidden xs:inline sm:inline">
                              {copiedId === (link.customAlias || link.shortId) ? 'Copied!' : 'Copy'}
                            </span>
                          </button>
                          <a
                            href={getShortUrl(link.customAlias || link.shortId)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2 bg-green-500/10 hover:bg-green-500/20 text-green-400 rounded-lg text-[10px] sm:text-xs font-medium transition-colors"
                          >
                            <ExternalLink size={12} />
                            <span className="hidden xs:inline sm:inline">Short</span>
                          </a>
                          <a
                            href={sanitizeHref(link.originalUrl)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2 bg-gray-700/50 hover:bg-gray-700 text-gray-300 rounded-lg text-[10px] sm:text-xs font-medium transition-colors"
                          >
                            <ExternalLink size={12} />
                            <span className="hidden xs:inline sm:inline">Original</span>
                          </a>
                        </div>
                        <div className="bg-gray-800/50 rounded-lg p-2 sm:p-3 mb-3">
                          <div className="flex items-center gap-1 text-gray-500 mb-1 text-[10px] sm:text-xs">
                            <LinkIcon size={10} /> Destination
                          </div>
                          <p className="text-blue-400 break-all text-[10px] sm:text-xs leading-relaxed line-clamp-2 sm:line-clamp-3">
                            {link.originalUrl}
                          </p>
                        </div>
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 sm:gap-2">
                          <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                            <Lock size={12} className="mx-auto mb-0.5 text-gray-500" />
                            <div
                              className={`text-[10px] sm:text-xs ${link.isPasswordProtected ? 'text-purple-400' : 'text-gray-600'}`}
                            >
                              {link.isPasswordProtected ? '🔒' : '—'}
                            </div>
                          </div>
                          <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                            <Timer size={12} className="mx-auto mb-0.5 text-gray-500" />
                            <div
                              className={`text-[10px] sm:text-xs truncate ${link.expiresAt ? (new Date(link.expiresAt) < new Date() ? 'text-red-400' : 'text-amber-400') : 'text-gray-600'}`}
                            >
                              {link.expiresAt
                                ? new Date(link.expiresAt).toLocaleDateString('en-US', {
                                    month: 'short',
                                    day: 'numeric',
                                  })
                                : '—'}
                            </div>
                          </div>
                          <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                            <CalendarClock size={12} className="mx-auto mb-0.5 text-gray-500" />
                            <div
                              className={`text-[10px] sm:text-xs truncate ${link.activeStartTime ? 'text-blue-400' : 'text-gray-600'}`}
                            >
                              {link.activeStartTime
                                ? new Date(link.activeStartTime).toLocaleDateString('en-US', {
                                    month: 'short',
                                    day: 'numeric',
                                  })
                                : '—'}
                            </div>
                          </div>
                          <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                            <Smartphone size={12} className="mx-auto mb-0.5 text-gray-500" />
                            <div
                              className={`text-[10px] sm:text-xs ${link.deviceRedirects?.enabled ? 'text-cyan-400' : 'text-gray-600'}`}
                            >
                              {link.deviceRedirects?.enabled
                                ? link.deviceRedirects.rules?.length || 0
                                : '—'}
                            </div>
                          </div>
                          <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                            <Clock size={12} className="mx-auto mb-0.5 text-gray-500" />
                            <div
                              className={`text-[10px] sm:text-xs ${link.timeRedirects?.enabled ? 'text-indigo-400' : 'text-gray-600'}`}
                            >
                              {link.timeRedirects?.enabled
                                ? link.timeRedirects.rules?.length || 0
                                : '—'}
                            </div>
                          </div>
                          <div className="bg-gray-800/50 rounded-lg p-1.5 sm:p-2 text-center">
                            <ShieldAlert size={12} className="mx-auto mb-0.5 text-gray-500" />
                            <div
                              className={`text-[10px] sm:text-xs ${link.safetyStatus === 'safe' ? 'text-green-400' : link.safetyStatus === 'malware' || link.safetyStatus === 'phishing' ? 'text-red-400' : 'text-gray-500'}`}
                            >
                              {link.safetyStatus === 'safe'
                                ? '✅'
                                : link.safetyStatus === 'malware' ||
                                    link.safetyStatus === 'phishing' ||
                                    link.safetyStatus === 'unwanted'
                                  ? '⚠️'
                                  : link.safetyStatus === 'pending'
                                    ? '⏳'
                                    : '—'}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {totalPages > 1 && !showAll && (
        <div className="flex justify-center items-center gap-4 mt-6">
          <button
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page === 1 || isLoading}
            className="px-4 py-2 rounded-lg bg-gray-800 text-white disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-700 transition"
          >
            Previous
          </button>
          <span className="text-gray-400">
            Page {page} of {totalPages}
          </span>
          <button
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page === totalPages || isLoading}
            className="px-4 py-2 rounded-lg bg-gray-800 text-white disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-700 transition"
          >
            Next
          </button>
        </div>
      )}

      {/* QR Code Modal - Branded with Link Info */}
      {qrModalLink &&
        createPortal(
          <div
            className="fixed inset-0 z-[1000] flex items-center justify-center p-4 bg-gray-950/85 sm:bg-gray-900/80 sm:backdrop-blur-sm touch-none"
            onClick={() => setQrModalLink(null)}
          >
            {/* Modal */}
            <div
              data-modal-content
              className="relative w-full max-w-lg bg-gray-900 border border-gray-800 rounded-2xl shadow-2xl animate-modal-in overflow-hidden flex flex-col max-h-[90dvh] overscroll-contain"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Branded Header */}
              <div className="relative overflow-hidden bg-gradient-to-br from-green-500/20 via-emerald-500/10 to-transparent p-5 border-b border-gray-800 shrink-0">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-green-500 to-emerald-600 flex items-center justify-center shadow-lg shadow-green-500/20">
                      <QrCode size={22} className="text-white" />
                    </div>
                    <div>
                      <h2 className="text-lg font-bold text-white truncate max-w-[200px] sm:max-w-[280px]">
                        {qrModalLink.title || 'QR Codes'}
                      </h2>
                      <p className="text-sm text-emerald-300/80">Download for your marketing</p>
                    </div>
                  </div>
                  <button
                    onClick={() => setQrModalLink(null)}
                    aria-label="Close QR modal"
                    className="p-2 text-gray-400 hover:text-white bg-gray-800/50 hover:bg-gray-800 rounded-full transition-colors"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              {/* Content */}
              <div className="p-5 space-y-5 flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar">
                {/* Primary QR - Custom Alias or Short ID */}
                <div className="bg-gradient-to-br from-purple-500/5 to-blue-500/5 rounded-xl p-4 border border-purple-500/20">
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      {qrModalLink.customAlias ? (
                        <>
                          <Sparkles size={14} className="text-purple-400" />
                          <span className="text-sm font-medium text-white">Custom Link</span>
                        </>
                      ) : (
                        <>
                          <LinkIcon size={14} className="text-blue-400" />
                          <span className="text-sm font-medium text-white">Short Link</span>
                        </>
                      )}
                    </div>
                    <span className="text-xs px-2 py-0.5 bg-green-500/10 text-green-400 rounded-full border border-green-500/20">
                      Recommended
                    </span>
                  </div>

                  <div className="flex flex-col sm:flex-row items-center gap-4">
                    <div id="primary-qr" className="bg-white p-3 rounded-xl shadow-lg shrink-0">
                      <QRCodeSVG
                        value={getShortUrl(qrModalLink.customAlias || qrModalLink.shortId)}
                        size={120}
                        level="H"
                      />
                    </div>

                    <div className="flex-1 w-full text-center sm:text-left min-w-0">
                      <p
                        className={`font-mono text-lg font-semibold bg-gradient-to-r ${qrModalLink.customAlias ? 'from-purple-400 to-pink-400' : 'from-blue-400 to-cyan-400'} bg-clip-text text-transparent`}
                      >
                        /{qrModalLink.customAlias || qrModalLink.shortId}
                      </p>
                      <p
                        className="text-xs text-gray-500 mt-1 truncate"
                        title={getShortUrl(qrModalLink.customAlias || qrModalLink.shortId)}
                      >
                        {getDisplayShortUrl(qrModalLink.customAlias || qrModalLink.shortId, {
                          maxDomainLength: 20,
                        })}
                      </p>

                      <div className="flex flex-wrap justify-center sm:justify-start gap-2 mt-3">
                        <button
                          onClick={async () => {
                            const ok = await resilientCopy(
                              getShortUrl(qrModalLink.customAlias || qrModalLink.shortId),
                              { showToast: true, toastMessage: 'Link copied!' }
                            );
                            if (ok) {
                              setCopiedId('primary-url');
                              setTimeout(() => setCopiedId(null), 2000);
                            }
                          }}
                          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-all ${
                            copiedId === 'primary-url'
                              ? 'bg-green-500 text-white'
                              : 'bg-gray-800 hover:bg-gray-700 text-gray-300 hover:text-white'
                          }`}
                        >
                          {copiedId === 'primary-url' ? <Check size={14} /> : <Copy size={14} />}
                          {copiedId === 'primary-url' ? 'Copied!' : 'Copy Link'}
                        </button>
                        <button
                          onClick={() =>
                            share({
                              title: qrModalLink.title || qrModalLink.customAlias || qrModalLink.shortId,
                              text: `Check out: ${qrModalLink.originalUrl}`,
                              url: getShortUrl(qrModalLink.customAlias || qrModalLink.shortId),
                            })
                          }
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-600 hover:bg-purple-500 text-white rounded-lg text-sm font-medium transition-colors shadow-sm"
                        >
                          <Share2 size={14} />
                          Share
                        </button>
                        <button
                          onClick={() =>
                            exportQrCode({
                              exportToPng,
                              selector: '#primary-qr',
                              filename: `qr-${qrModalLink.customAlias || qrModalLink.shortId}.png`,
                            })
                          }
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-white text-gray-900 hover:bg-gray-100 rounded-lg text-sm font-medium transition-colors"
                        >
                          <Download size={14} />
                          Download
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Secondary QR - Show original shortId if custom alias exists */}
                {qrModalLink.customAlias && (
                  <div className="bg-gray-800/30 rounded-xl p-4 border border-gray-700/30">
                    <div className="flex items-center gap-2 mb-3">
                      <LinkIcon size={14} className="text-blue-400" />
                      <span className="text-sm font-medium text-gray-300">Original Short ID</span>
                    </div>

                    <div className="flex flex-col sm:flex-row items-center gap-4">
                      <div
                        id="secondary-qr"
                        className="bg-white p-2 rounded-lg shadow opacity-80 shrink-0"
                      >
                        <QRCodeSVG value={getShortUrl(qrModalLink.shortId)} size={80} level="M" />
                      </div>

                      <div className="flex-1 w-full text-center sm:text-left">
                        <p className="font-mono text-sm text-blue-400">/{qrModalLink.shortId}</p>
                        <p className="text-xs text-gray-500 mt-1">Permanent link ID</p>

                        <div className="flex flex-wrap justify-center sm:justify-start gap-2 mt-2">
                          <button
                            onClick={async () => {
                              const ok = await resilientCopy(getShortUrl(qrModalLink.shortId), {
                                showToast: true,
                                toastMessage: 'Link copied!',
                              });
                              if (ok) {
                                setCopiedId('secondary-url');
                                setTimeout(() => setCopiedId(null), 2000);
                              }
                            }}
                            className={`flex items-center gap-1 px-2 py-1 rounded text-xs transition-all ${
                              copiedId === 'secondary-url'
                                ? 'bg-green-500/20 text-green-400'
                                : 'bg-gray-700/50 text-gray-400 hover:text-white hover:bg-gray-700'
                            }`}
                          >
                            {copiedId === 'secondary-url' ? (
                              <Check size={12} />
                            ) : (
                              <Copy size={12} />
                            )}
                            Copy
                          </button>
                          <button
                            onClick={() =>
                              exportQrCode({
                                exportToPng,
                                selector: '#secondary-qr',
                                filename: `qr-${qrModalLink.shortId}.png`,
                              })
                            }
                            className="flex items-center gap-1 px-2 py-1 bg-gray-700/50 text-gray-400 hover:text-white hover:bg-gray-700 rounded text-xs transition-colors"
                          >
                            <Download size={12} />
                            Download
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Link Info Section */}
                <div className="bg-gray-800/20 rounded-xl p-4 border border-gray-700/30 space-y-3">
                  <div className="flex items-center gap-2">
                    <LinkIcon size={14} className="text-gray-500" />
                    <span className="text-xs text-gray-500 uppercase tracking-wider">
                      Link Info
                    </span>
                  </div>

                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-gray-500">Redirects to:</span>
                      <span
                        className="text-gray-300 truncate max-w-[200px] sm:max-w-[280px]"
                        title={qrModalLink.originalUrl}
                      >
                        {qrModalLink.originalUrl}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-500">Clicks:</span>
                      <span className="text-purple-400 font-medium">{qrModalLink.clicks}</span>
                    </div>
                    {qrModalLink.isPasswordProtected && (
                      <div className="flex justify-between">
                        <span className="text-gray-500">Protection:</span>
                        <span className="text-purple-400 flex items-center gap-1">
                          <Lock size={12} />
                          Password
                        </span>
                      </div>
                    )}
                    {qrModalLink.expiresAt && (
                      <div className="flex justify-between">
                        <span className="text-gray-500">Expires:</span>
                        <span
                          className={`${new Date(qrModalLink.expiresAt) < new Date() ? 'text-red-400' : 'text-amber-400'}`}
                        >
                          {new Date(qrModalLink.expiresAt).toLocaleDateString()}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Footer */}
              <div className="p-5 pt-0 flex justify-end">
                <button
                  onClick={() => setQrModalLink(null)}
                  className="px-6 py-2.5 bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-500 hover:to-green-500 text-white rounded-xl transition-all font-medium shadow-lg shadow-emerald-500/20"
                >
                  Done
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Create Link Modal */}
      {isCreateModalOpen && (
        <Suspense fallback={null}>
          <CreateLinkModal
            isOpen={isCreateModalOpen}
            onClose={() => setIsCreateModalOpen(false)}
            onSuccess={handleLinkCreated}
          />
        </Suspense>
      )}

      {/* Edit Link Modal */}
      {editingLink && (
        <Suspense fallback={null}>
          <EditLinkModal
            isOpen={!!editingLink}
            onClose={() => setEditingLink(null)}
            onSuccess={handleLinkUpdated}
            link={editingLink}
          />
        </Suspense>
      )}

      {/* Link Success Modal - Shows after creating a link */}
      <LinkSuccessModal
        isOpen={!!createdLink}
        onClose={() => setCreatedLink(null)}
        linkData={createdLink}
      />
    </div>
  );
};

export default UserDashboard;
