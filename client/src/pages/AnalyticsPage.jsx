import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { useParams, Link } from 'react-router';
import {
  ArrowLeft,
  Calendar,
  Globe,
  Smartphone,
  Link as LinkIcon,
  AlertCircle,
  Download,
  Bot,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import api from '../api/axios';
import { useAuth } from '../context/AuthContext';
import { sanitizeHref } from '../utils/urlUtils';
import showToast from '../utils/toastUtils';
import { AnalyticsSkeleton } from '../components/ui/Skeletons';
import {
  userQueryKey,
  getCachedQuery,
  getInflightQuery,
  setCachedQuery,
  registerSoftRefreshHandler,
} from '../utils/queryCache';
const ClickChart = lazy(() => import('../components/charts/ClickChart'));
const DeviceChart = lazy(() => import('../components/charts/DeviceChart'));
const LocationChart = lazy(() => import('../components/charts/LocationChart'));

const DATE_RANGES = [
  { id: '24h', label: '24h' },
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
  { id: '90d', label: '90d' },
  { id: 'all', label: 'All' },
];

const AnalyticsPage = () => {
  const { user, isAuthChecking } = useAuth();
  const userId = user?._id || user?.id;
  const { shortId } = useParams();
  const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const [range, setRange] = useState('all');
  const [excludeBots, setExcludeBots] = useState(false);

  const buildCacheKey = useCallback(
    (sid, r, bots) =>
      sid ? userQueryKey(userId, `analytics:${sid}:${r}:${bots}:${userTz}`) : null,
    [userId, userTz]
  );

  const initialCached = getCachedQuery(buildCacheKey(shortId, 'all', false), { persist: true })?.data;
  const [data, setData] = useState(() => initialCached || null);
  const [loading, setLoading] = useState(() => Boolean(shortId) && !initialCached);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [exporting, setExporting] = useState(false);

  // Hydrate from SWR cache immediately on shortId/range/filter switch (0ms range toggles!)
  useEffect(() => {
    if (!shortId) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    const cached = getCachedQuery(buildCacheKey(shortId, range, excludeBots), { persist: true });
    if (cached?.data) {
      setData(cached.data);
      setError(null);
      setLoading(false);
    } else {
      setData(null);
      setError(null);
      setLoading(true);
    }
  }, [shortId, range, excludeBots, buildCacheKey]);

  const fetchAnalytics = useCallback(
    async ({ signal, force = false } = {}) => {
      if (!shortId) return;
      const cacheKey = buildCacheKey(shortId, range, excludeBots);
      const cached = !force ? getCachedQuery(cacheKey, { persist: true }) : null;
      if (cached?.data && !cached.stale && Date.now() - cached.updatedAt < 30_000) {
        setData(cached.data);
        setLoading(false);
        setRefreshing(false);
        return;
      }

      try {
        setError(null);
        setRefreshing(true);
        const inflight = !force ? getInflightQuery(cacheKey) : null;
        let payload;
        if (inflight) {
          payload = await inflight;
        } else {
          const params = { tz: userTz, range };
          if (excludeBots) {
            params.excludeBots = 'true';
          }
          const response = await api.get(`/analytics/${shortId}`, {
            params,
            headers: { 'x-timezone': userTz },
            signal,
          });
          payload = response.data;
        }
        if (signal?.aborted) return;
        setData(payload);
        if (cacheKey) {
          setCachedQuery(cacheKey, payload, { persist: true });
        }
      } catch (err) {
        if (err.name === 'CanceledError' || err.code === 'ERR_CANCELED' || signal?.aborted) {
          return;
        }
        if (!navigator.onLine && cached?.data) {
          setData(cached.data);
          return;
        }
        console.error(err);
        setError(err.response?.data?.message || 'Failed to load analytics');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [shortId, range, excludeBots, userTz, buildCacheKey]
  );

  useEffect(() => {
    const controller = new AbortController();
    // Only fetch if user is authenticated AND auth check is complete
    // This prevents 401 errors when cached user exists but token isn't refreshed yet
    if (shortId && user && !isAuthChecking) {
      fetchAnalytics({ signal: controller.signal });
    } else if (!shortId) {
      setError(null);
      setLoading(false);
      setRefreshing(false);
    }
    return () => controller.abort();
  }, [shortId, user, isAuthChecking, fetchAnalytics]);

  // Register smooth in-place pull-to-refresh handler
  useEffect(() => {
    if (!shortId) return undefined;
    return registerSoftRefreshHandler(() => fetchAnalytics({ force: true }));
  }, [shortId, fetchAnalytics]);

  const handleExportCsv = async () => {
    if (!shortId || exporting) return;
    setExporting(true);
    try {
      const params = { range };
      if (excludeBots) {
        params.excludeBots = 'true';
      }
      const response = await api.get(`/analytics/${shortId}/export`, {
        params,
        responseType: 'blob',
      });
      const blob = new Blob([response.data], { type: 'text/csv;charset=utf-8;' });
      const blobUrl = URL.createObjectURL(blob);
      const linkEl = document.createElement('a');
      linkEl.href = blobUrl;
      linkEl.download = `linksnap-analytics-${shortId}-${range}.csv`;
      document.body.appendChild(linkEl);
      linkEl.click();
      document.body.removeChild(linkEl);
      URL.revokeObjectURL(blobUrl);
      showToast.success('Analytics CSV exported');
    } catch (err) {
      let msg = 'Failed to export analytics CSV';
      try {
        if (err.response?.data instanceof Blob) {
          const text = await err.response.data.text();
          const parsed = JSON.parse(text);
          if (parsed?.message) msg = parsed.message;
        } else if (err.response?.data?.message) {
          msg = err.response.data.message;
        }
      } catch {
        // Fallback to default message
      }
      showToast.error(msg);
    } finally {
      setExporting(false);
    }
  };

  // No link selected - show prompt to select a link
  if (!shortId && !loading) {
    return (
      <div className="max-w-4xl mx-auto mt-10 px-4">
        <div className="glass-dark p-8 rounded-2xl border border-white/10 text-center">
          <div className="w-16 h-16 bg-blue-500/10 rounded-full flex items-center justify-center mx-auto mb-4 text-blue-400">
            <LinkIcon size={32} />
          </div>
          <h3 className="text-xl font-bold text-white mb-2">Select a Link</h3>
          <p className="text-gray-400 mb-6">
            Choose a link from your dashboard to view its analytics
          </p>
          <Link
            to="/dashboard/links"
            className="inline-flex items-center gap-2 px-4 py-2 bg-blue-500 hover:bg-blue-600 rounded-lg text-white transition-colors"
          >
            Go to Links
          </Link>
        </div>
      </div>
    );
  }

  if (loading || (!error && !data)) {
    return <AnalyticsSkeleton />;
  }

  if (error) {
    return (
      <div className="max-w-4xl mx-auto mt-10 px-4">
        <div className="glass-dark p-8 rounded-2xl border border-red-500/20 text-center">
          <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-4 text-red-500">
            <AlertCircle size={32} />
          </div>
          <h3 className="text-xl font-bold text-white mb-2">Analytics Not Found</h3>
          <p className="text-gray-400 mb-6">{error}</p>
          <Link
            to="/dashboard"
            className="inline-flex items-center gap-2 px-4 py-2 bg-white/10 hover:bg-white/20 rounded-lg text-white transition-colors"
          >
            <ArrowLeft size={18} /> Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  const { url, analytics = {} } = data;
  const totalClicks = url.clicks;
  const referrers = Array.isArray(analytics.clicksByReferrer) ? analytics.clicksByReferrer : null;
  const referrerTotal = referrers
    ? referrers.reduce((sum, item) => sum + (item.count || 0), 0)
    : 0;

  return (
    <div className="space-y-8 pb-10">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <Link
            to="/dashboard"
            className="inline-flex items-center gap-2 text-gray-400 hover:text-white mb-2 transition-colors"
          >
            <ArrowLeft size={16} /> Back to Dashboard
          </Link>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            Analytics for <span className="text-blue-400">/{url.shortId}</span>
          </h1>
          <a
            href={sanitizeHref(url.originalUrl)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm text-gray-500 hover:text-gray-300 truncate max-w-md block mt-1"
          >
            {url.originalUrl}
          </a>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="px-4 py-2 rounded-xl flex items-center gap-3 transition-colors duration-300" style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}>
            <div className="p-2 bg-blue-500/20 rounded-lg text-blue-400">
              <LinkIcon size={20} />
            </div>
            <div>
              <p className="text-xs text-gray-400 uppercase font-bold tracking-wider">
                Total Clicks
              </p>
              <p className="text-xl font-bold text-white">{totalClicks}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exporting}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium text-white bg-white/5 hover:bg-white/10 border border-white/10 transition-colors disabled:opacity-50"
          >
            {exporting ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <Download size={16} />
            )}
            <span>{exporting ? 'Exporting…' : 'Export CSV'}</span>
          </button>
        </div>
      </div>

      {/* Filter Bar: Date Range Chips & Bot Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
          role="group"
          aria-label="Date range filter"
        >
          {DATE_RANGES.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setRange(opt.id)}
              aria-pressed={range === opt.id}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                range === opt.id
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-gray-400 hover:text-white hover:bg-white/5'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          {refreshing && (
            <span className="inline-flex items-center gap-1.5 text-xs text-blue-400">
              <Loader2 size={13} className="animate-spin" />
              Updating…
            </span>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={excludeBots}
            onClick={() => setExcludeBots((prev) => !prev)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium border transition-all ${
              excludeBots
                ? 'bg-purple-500/20 text-purple-300 border-purple-500/40'
                : 'bg-white/5 text-gray-400 border-white/10 hover:text-white hover:bg-white/10'
            }`}
          >
            <Bot size={14} />
            <span>Exclude Bots</span>
            <span
              className={`inline-block w-2 h-2 rounded-full ${
                excludeBots ? 'bg-purple-400' : 'bg-gray-600'
              }`}
            />
          </button>
        </div>
      </div>

      {/* Main Chart */}
      <div className={`p-6 rounded-2xl transition-opacity duration-200 ${refreshing ? 'opacity-70' : 'opacity-100'}`} style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}>
        <div className="flex items-center gap-2 mb-6">
          <Calendar className="text-blue-400" size={20} />
          <h3 className="text-lg font-semibold text-white">Clicks Over Time</h3>
        </div>
        <Suspense
          fallback={
            <div className="h-64 flex flex-col justify-end gap-3 p-2">
              <div className="flex items-end gap-2 h-48">
                {[38, 62, 48, 82, 55, 74, 42, 68, 90, 52].map((h, i) => (
                  <div key={i} className="skeleton flex-1 rounded-t-lg bg-white/5" style={{ height: `${h}%` }} />
                ))}
              </div>
              <div className="skeleton h-3 w-full rounded bg-white/5" />
            </div>
          }
        >
          <ClickChart data={analytics.clicksByDate} />
        </Suspense>
      </div>

      {/* Secondary Charts Grid */}
      <div className={`grid grid-cols-1 lg:grid-cols-2 gap-6 transition-opacity duration-200 ${refreshing ? 'opacity-70' : 'opacity-100'}`}>
        {/* Devices */}
        <div className="p-6 rounded-2xl transition-colors duration-300" style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}>
          <div className="flex items-center gap-2 mb-6">
            <Smartphone className="text-purple-400" size={20} />
            <h3 className="text-lg font-semibold text-white">Devices &amp; Browsers</h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <h4 className="text-sm font-medium text-gray-400 mb-4 text-center">Device Type</h4>
              <Suspense
                fallback={
                  <div className="h-48 flex items-center justify-center">
                    <div className="skeleton h-36 w-36 rounded-full bg-white/5" />
                  </div>
                }
              >
                <DeviceChart data={analytics.clicksByDevice} />
              </Suspense>
            </div>
            <div>
              <h4 className="text-sm font-medium text-gray-400 mb-4 text-center">Browser</h4>
              <Suspense
                fallback={
                  <div className="h-48 flex items-center justify-center">
                    <div className="skeleton h-36 w-36 rounded-full bg-white/5" />
                  </div>
                }
              >
                <DeviceChart data={analytics.clicksByBrowser} />
              </Suspense>
            </div>
          </div>
        </div>

        {/* Locations */}
        <div className="p-6 rounded-2xl transition-colors duration-300" style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}>
          <div className="flex items-center gap-2 mb-6">
            <Globe className="text-green-400" size={20} />
            <h3 className="text-lg font-semibold text-white">Top Locations</h3>
          </div>
          <Suspense
            fallback={
              <div className="h-64 flex flex-col justify-center gap-3">
                {[80, 62, 48, 36, 24].map((w, i) => (
                  <div key={i} className="space-y-1.5">
                    <div className="skeleton h-3 w-24 rounded bg-white/5" />
                    <div className="skeleton h-4 rounded-lg bg-white/5" style={{ width: `${w}%` }} />
                  </div>
                ))}
              </div>
            }
          >
            <LocationChart data={analytics.clicksByLocation} />
          </Suspense>
        </div>
      </div>

      {/* Top Referrers Breakdown (rendered when returned by backend) */}
      {referrers && (
        <div
          className={`p-6 rounded-2xl transition-opacity duration-200 ${refreshing ? 'opacity-70' : 'opacity-100'}`}
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex items-center justify-between gap-2 mb-5">
            <div className="flex items-center gap-2">
              <ExternalLink className="text-cyan-400" size={20} />
              <h3 className="text-lg font-semibold text-white">Top Referrers</h3>
            </div>
            {referrerTotal > 0 && (
              <span className="text-xs text-gray-400">
                {referrerTotal.toLocaleString()} tracked visit{referrerTotal === 1 ? '' : 's'}
              </span>
            )}
          </div>
          {referrers.length === 0 ? (
            <div className="py-10 text-center text-sm text-gray-500">
              No referrer data recorded for this period yet.
            </div>
          ) : (
            <div className="space-y-3">
              {referrers.map((entry, idx) => {
                const label = entry._id || entry.referrer || entry.name || 'Direct';
                const count = entry.count || 0;
                const pct = referrerTotal > 0 ? Math.round((count / referrerTotal) * 100) : 0;
                return (
                  <div key={`${label}-${idx}`} className="space-y-1.5">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-gray-200 font-medium truncate pr-4">
                        {label === 'direct' ? 'Direct / Unknown' : label}
                      </span>
                      <span className="text-gray-400 text-xs font-mono shrink-0">
                        {count.toLocaleString()} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-white/5 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-blue-500 transition-all duration-300"
                        style={{ width: `${Math.max(pct, count > 0 ? 2 : 0)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default AnalyticsPage;
