import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { useParams, useNavigate, Link } from 'react-router';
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
  RefreshCw,
  Copy,
  Check,
  Clock,
  Sparkles,
  BarChart3,
  TrendingUp,
  Languages,
  Cpu,
  Monitor,
  GitBranch,
  Lock,
  Compass,
  Activity,
  LayoutGrid,
  MapPin,
} from 'lucide-react';
import api from '../api/axios';
import { useAuth } from '../context/AuthContext';
import { sanitizeHref } from '../utils/urlUtils';
import { getShortUrl } from '../utils/urlHelper';
import showToast from '../utils/toastUtils';
import { AnalyticsSkeleton } from '../components/ui/Skeletons';
import {
  userQueryKey,
  getCachedQuery,
  getInflightQuery,
  setCachedQuery,
  registerSoftRefreshHandler,
} from '../utils/queryCache';
import PrivacyBadgeModal from '../components/charts/PrivacyBadgeModal';
import LinkSwitcherDropdown from '../components/charts/LinkSwitcherDropdown';
import AnalyticsKpiGrid from '../components/charts/AnalyticsKpiGrid';
import AnalyticsInsightsPanel from '../components/charts/AnalyticsInsightsPanel';
import TopLinksCard from '../components/charts/TopLinksCard';
import TrafficAttributionCard from '../components/charts/TrafficAttributionCard';
import RecentActivityFeed from '../components/charts/RecentActivityFeed';
import ActivityHeatmap from '../components/charts/ActivityHeatmap';
import TechBotsSection from '../components/charts/TechBotsSection';

// Keep Recharts strictly lazy-loaded so chart-vendor stays out of initial app boot
const ClickChart = lazy(() => import('../components/charts/ClickChart'));
const DeviceChart = lazy(() => import('../components/charts/DeviceChart'));
const LocationChart = lazy(() => import('../components/charts/LocationChart'));
const PeakActivityChart = lazy(() => import('../components/charts/PeakActivityChart'));

const DATE_RANGES = [
  { id: '24h', label: '24h' },
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
  { id: '90d', label: '90d' },
  { id: 'all', label: 'All' },
];

const GEO_TABS = [
  { id: 'countries', label: 'Countries', mode: 'country', color: '#34d399' },
  { id: 'regions', label: 'Regions / States', mode: 'raw', color: '#2dd4bf' },
  { id: 'cities', label: 'Cities', mode: 'raw', color: '#38bdf8' },
  { id: 'continents', label: 'Continents', mode: 'continent', color: '#a78bfa' },
  { id: 'timezones', label: 'Timezones', mode: 'raw', color: '#60a5fa' },
];

const TECH_DONUT_TABS = [
  { id: 'device', label: 'Devices', Icon: Smartphone },
  { id: 'vendor', label: 'Brands', Icon: Cpu },
  { id: 'os', label: 'OS', Icon: Monitor },
  { id: 'browser', label: 'Browsers', Icon: Globe },
  { id: 'language', label: 'Languages', Icon: Languages },
];

const CONTINENT_NAMES = {
  AF: 'Africa',
  AN: 'Antarctica',
  AS: 'Asia',
  EU: 'Europe',
  NA: 'North America',
  OC: 'Oceania',
  SA: 'South America',
};

let languageDisplayNames = null;
let regionDisplayNames = null;
try {
  if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
    languageDisplayNames = new Intl.DisplayNames(['en'], { type: 'language' });
    regionDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });
  }
} catch {
  languageDisplayNames = null;
  regionDisplayNames = null;
}

const formatLanguageEntries = (entries = []) => {
  if (!Array.isArray(entries)) return [];
  return entries.map((entry) => {
    const code = String(entry?._id || 'Unknown').trim();
    if (!code || code === 'Unknown') {
      return { ...entry, _id: 'Unknown' };
    }
    if (languageDisplayNames && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,4})?$/.test(code)) {
      try {
        const displayName = languageDisplayNames.of(code);
        if (displayName && displayName.toLowerCase() !== code.toLowerCase()) {
          return { ...entry, _id: `${displayName} (${code.toLowerCase()})` };
        }
      } catch {
        // Fallback to raw tag
      }
    }
    return { ...entry, _id: code };
  });
};

const extractSafeGeoText = (val) => {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed && trimmed !== '[object Object]' ? trimmed : null;
  }
  if (val && typeof val === 'object') {
    return (
      extractSafeGeoText(val.region) ||
      extractSafeGeoText(val.city) ||
      extractSafeGeoText(val.country) ||
      extractSafeGeoText(val.name) ||
      null
    );
  }
  return null;
};

const formatGeoItemLabel = (entry, mode) => {
  const raw =
    extractSafeGeoText(entry?._id) ||
    extractSafeGeoText(entry?.region) ||
    extractSafeGeoText(entry?.city) ||
    extractSafeGeoText(entry?.country);
  if (!raw || raw === 'Unknown') return 'Unknown';
  if (mode === 'continent' && CONTINENT_NAMES[raw.toUpperCase()]) {
    return CONTINENT_NAMES[raw.toUpperCase()];
  }
  if (mode === 'country' && /^[A-Z]{2}$/.test(raw) && regionDisplayNames) {
    try {
      const resolved = regionDisplayNames.of(raw);
      if (resolved && resolved !== raw) return resolved;
    } catch {
      // Fallback
    }
  }
  return raw;
};

const ChartBarFallback = () => (
  <div className="h-64 flex flex-col justify-end gap-3 p-2">
    <div className="flex items-end gap-2 h-48">
      {[38, 62, 48, 82, 55, 74, 42, 68, 90, 52].map((h, i) => (
        <div
          key={i}
          className="skeleton flex-1 rounded-t-lg bg-white/5"
          style={{ height: `${h}%` }}
        />
      ))}
    </div>
    <div className="skeleton h-3 w-full rounded bg-white/5" />
  </div>
);

const DonutFallback = () => (
  <div className="h-52 flex items-center justify-center">
    <div className="skeleton h-36 w-36 rounded-full bg-white/5" />
  </div>
);

const HorizontalBarFallback = () => (
  <div className="h-64 flex flex-col justify-center gap-3">
    {[80, 62, 48, 36, 24].map((w, i) => (
      <div key={i} className="space-y-1.5">
        <div className="skeleton h-3 w-24 rounded bg-white/5" />
        <div className="skeleton h-4 rounded-lg bg-white/5" style={{ width: `${w}%` }} />
      </div>
    ))}
  </div>
);

const SmartRoutingCard = ({ clicksByDeviceMatch = [], clicksByTimeMatch = [], url = null }) => {
  const deviceMatches = Array.isArray(clicksByDeviceMatch) ? clicksByDeviceMatch : [];
  const timeMatches = Array.isArray(clicksByTimeMatch) ? clicksByTimeMatch : [];
  const deviceTotal = deviceMatches.reduce((s, e) => s + Number(e.count || 0), 0);
  const timeTotal = timeMatches.reduce((s, e) => s + Number(e.count || 0), 0);

  return (
    <div
      className="p-5 sm:p-6 rounded-2xl min-w-0 transition-colors duration-300"
      style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-lg bg-violet-500/15 text-violet-400 shrink-0">
            <GitBranch size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-semibold text-white truncate">
              Smart Routing Breakdown
            </h3>
            <p className="text-xs text-gray-400">
              Device-targeting &amp; time-scheduled redirect rule matches
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {url?.deviceRedirects?.enabled && (
            <span className="px-2.5 py-1 rounded-lg bg-purple-500/15 border border-purple-500/30 text-[11px] font-medium text-purple-300">
              Device Routing Active
            </span>
          )}
          {url?.timeRedirects?.enabled && (
            <span className="px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-[11px] font-medium text-cyan-300">
              Time Routing Active
            </span>
          )}
        </div>
      </div>

      {deviceMatches.length === 0 && timeMatches.length === 0 ? (
        <p className="text-sm text-gray-500 py-6 text-center">
          No smart-routing rule matches recorded in this period yet.
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Device Routing Matches */}
          <div className="space-y-3 min-w-0">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
              Device Rules
            </h4>
            {deviceMatches.length === 0 ? (
              <p className="text-xs text-gray-500 py-3">No device routing matches yet.</p>
            ) : (
              deviceMatches.map((entry, idx) => {
                const label = entry._id || 'default';
                const count = Number(entry.count || 0);
                const pct =
                  typeof entry.share === 'number'
                    ? entry.share
                    : deviceTotal > 0
                      ? Math.round((count / deviceTotal) * 1000) / 10
                      : 0;
                return (
                  <div key={`dev-${label}-${idx}`} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-gray-200 font-medium capitalize truncate pr-3">
                        {String(label).replace(/[_-]/g, ' ')}
                      </span>
                      <span className="font-mono text-gray-400 shrink-0">
                        {count.toLocaleString()} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-white/5 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-violet-500 to-fuchsia-500 transition-all duration-300"
                        style={{ width: `${Math.max(pct, count > 0 ? 2 : 0)}%` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Time Routing Matches */}
          <div className="space-y-3 min-w-0">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
              Time-Schedule Rules
            </h4>
            {timeMatches.length === 0 ? (
              <p className="text-xs text-gray-500 py-3">No time-routing rule matches yet.</p>
            ) : (
              timeMatches.map((entry, idx) => {
                const label = entry._id || 'default';
                const count = Number(entry.count || 0);
                const pct =
                  typeof entry.share === 'number'
                    ? entry.share
                    : timeTotal > 0
                      ? Math.round((count / timeTotal) * 1000) / 10
                      : 0;
                return (
                  <div key={`time-${label}-${idx}`} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-gray-200 font-medium capitalize truncate pr-3">
                        {String(label).replace(/[_-]/g, ' ')}
                      </span>
                      <span className="font-mono text-gray-400 shrink-0">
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
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

const AnalyticsPage = () => {
  const { user, isAuthChecking } = useAuth();
  const userId = user?._id || user?.id;
  const { shortId } = useParams();
  const navigate = useNavigate();
  const isOverview = !shortId;

  const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  // Default to 30d on Complete View (enables period growth % & matches sidebar prefetch),
  // and 'all' on direct Individual Link entry (matches UserDashboard hover prefetch).
  const [range, setRange] = useState(() => (shortId ? 'all' : '30d'));
  const [excludeBots, setExcludeBots] = useState(false);
  const [sectionTab, setSectionTab] = useState('overview');
  const [trendChartType, setTrendChartType] = useState('area');
  const [geoTab, setGeoTab] = useState('countries');
  const [techTab, setTechTab] = useState('device');
  const [copiedSlug, setCopiedSlug] = useState(false);
  const copiedTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const buildCacheKey = useCallback(
    (sid, r, bots) =>
      userQueryKey(
        userId,
        sid ? `analytics:${sid}:${r}:${bots}:${userTz}` : `analytics:overview:${r}:${bots}:${userTz}`
      ),
    [userId, userTz]
  );

  const linksListCacheKey = userQueryKey(userId, 'analytics:links-list');

  const initialCacheKey = buildCacheKey(shortId, shortId ? 'all' : '30d', false);
  const initialCached = getCachedQuery(initialCacheKey, { persist: true })?.data;

  const [data, setData] = useState(() => initialCached || null);
  const [linksList, setLinksList] = useState(() => {
    if (Array.isArray(initialCached?.linksList)) return initialCached.linksList;
    const cachedList = getCachedQuery(linksListCacheKey, { persist: true })?.data;
    return Array.isArray(cachedList) ? cachedList : [];
  });
  const [loading, setLoading] = useState(() => !initialCached);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [exporting, setExporting] = useState(false);

  // Hydrate from SWR cache immediately on shortId/range/filter switch (0ms transitions!)
  useEffect(() => {
    const cacheKey = buildCacheKey(shortId, range, excludeBots);
    const cached = getCachedQuery(cacheKey, { persist: true });
    if (cached?.data) {
      setData(cached.data);
      if (Array.isArray(cached.data.linksList)) {
        setLinksList(cached.data.linksList);
      }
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
      const cacheKey = buildCacheKey(shortId, range, excludeBots);
      const cached = !force ? getCachedQuery(cacheKey, { persist: true }) : null;
      if (cached?.data && !cached.stale && Date.now() - cached.updatedAt < 30_000) {
        setData(cached.data);
        if (Array.isArray(cached.data.linksList)) {
          setLinksList(cached.data.linksList);
        }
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
          const endpoint = shortId
            ? `/analytics/${encodeURIComponent(shortId)}`
            : '/analytics/overview';
          const response = await api.get(endpoint, {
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
        if (Array.isArray(payload?.linksList)) {
          setLinksList(payload.linksList);
          if (linksListCacheKey) {
            setCachedQuery(linksListCacheKey, payload.linksList, { persist: true });
          }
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
    [shortId, range, excludeBots, userTz, buildCacheKey, linksListCacheKey]
  );

  // Main data fetch effect
  useEffect(() => {
    const controller = new AbortController();
    if (user && !isAuthChecking) {
      fetchAnalytics({ signal: controller.signal });
    }
    return () => controller.abort();
  }, [user, isAuthChecking, fetchAnalytics]);

  // Populate switcher links list when landing directly on an individual link page
  useEffect(() => {
    if (!shortId || !user || isAuthChecking || linksList.length > 0) return undefined;
    const cachedList = getCachedQuery(linksListCacheKey, { persist: true })?.data;
    if (Array.isArray(cachedList) && cachedList.length > 0) {
      setLinksList(cachedList);
      return undefined;
    }

    const controller = new AbortController();
    api
      .get('/url/my-links', {
        params: { page: 1, limit: 100 },
        signal: controller.signal,
        skipConnectionErrorModal: true,
      })
      .then((res) => {
        if (controller.signal.aborted) return;
        const urls = Array.isArray(res.data?.urls) ? res.data.urls : [];
        if (urls.length > 0) {
          setLinksList(urls);
          if (linksListCacheKey) {
            setCachedQuery(linksListCacheKey, urls, { persist: true });
          }
        }
      })
      .catch(() => {
        // Non-critical for individual link view
      });

    return () => controller.abort();
  }, [shortId, user, isAuthChecking, linksList.length, linksListCacheKey]);

  // Register smooth in-place pull-to-refresh handler
  useEffect(() => {
    return registerSoftRefreshHandler(() => fetchAnalytics({ force: true }));
  }, [fetchAnalytics]);

  // Refresh analytics when links are created, updated, or deleted via sidebar modal
  useEffect(() => {
    const handleMutation = () => {
      fetchAnalytics({ force: true });
    };
    window.addEventListener('link:created', handleMutation);
    window.addEventListener('link:updated', handleMutation);
    window.addEventListener('link:deleted', handleMutation);
    return () => {
      window.removeEventListener('link:created', handleMutation);
      window.removeEventListener('link:updated', handleMutation);
      window.removeEventListener('link:deleted', handleMutation);
    };
  }, [fetchAnalytics]);

  const handleSelectLink = (slug) => {
    if (!slug) {
      navigate('/dashboard/analytics');
    } else {
      navigate(`/dashboard/analytics/${encodeURIComponent(slug)}`);
    }
  };

  const handleCopyShortUrl = async (slug) => {
    if (!slug) return;
    try {
      await navigator.clipboard.writeText(getShortUrl(slug));
      setCopiedSlug(true);
      showToast.success('Short link copied to clipboard');
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopiedSlug(false), 2000);
    } catch {
      showToast.error('Failed to copy link');
    }
  };

  const handleExportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const params = { range };
      if (excludeBots) {
        params.excludeBots = 'true';
      }
      const endpoint = shortId
        ? `/analytics/${encodeURIComponent(shortId)}/export`
        : '/analytics/overview/export';
      const response = await api.get(endpoint, {
        params,
        responseType: 'blob',
      });
      const blob = new Blob([response.data], { type: 'text/csv;charset=utf-8;' });
      const blobUrl = URL.createObjectURL(blob);
      const linkEl = document.createElement('a');
      linkEl.href = blobUrl;
      linkEl.download = shortId
        ? `linksnap-analytics-${shortId}-${range}.csv`
        : `linksnap-analytics-overview-${range}.csv`;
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
          <h3 className="text-xl font-bold text-white mb-2">
            {shortId ? 'Link Analytics Unavailable' : 'Analytics Unavailable'}
          </h3>
          <p className="text-gray-400 mb-6">{error}</p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {shortId && (
              <button
                type="button"
                onClick={() => handleSelectLink(null)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-xl text-sm font-medium text-white transition-colors"
              >
                <BarChart3 size={16} /> View All Links Analytics
              </button>
            )}
            <button
              type="button"
              onClick={() => fetchAnalytics({ force: true })}
              className="inline-flex items-center gap-2 px-4 py-2 bg-white/10 hover:bg-white/20 rounded-xl text-sm font-medium text-white transition-colors"
            >
              <RefreshCw size={16} /> Retry
            </button>
            <Link
              to="/dashboard"
              className="inline-flex items-center gap-2 px-4 py-2 bg-white/5 hover:bg-white/10 rounded-xl text-sm font-medium text-gray-300 transition-colors"
            >
              <ArrowLeft size={16} /> Back to Dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Normalize Complete View vs Individual Link View payloads into unified structures
  const url = isOverview ? null : data?.url || null;
  const analytics = isOverview ? data || {} : data?.analytics || {};
  const meta = data?.meta || analytics?.meta || {};
  const summary = analytics.summary || {};
  const insights = analytics.insights || data?.insights || null;

  const clicksByDate = Array.isArray(analytics.clicksByDate) ? analytics.clicksByDate : [];
  const clicksByHour = Array.isArray(analytics.clicksByHour) ? analytics.clicksByHour : [];
  const clicksByDayOfWeek = Array.isArray(analytics.clicksByDayOfWeek)
    ? analytics.clicksByDayOfWeek
    : [];
  const activityMatrix = analytics.activityMatrix || null;

  // Geo breakdowns
  const clicksByCountry = Array.isArray(analytics.clicksByCountry)
    ? analytics.clicksByCountry
    : Array.isArray(analytics.clicksByLocation)
      ? analytics.clicksByLocation
      : [];
  const clicksByRegion = Array.isArray(analytics.clicksByRegion) ? analytics.clicksByRegion : [];
  const clicksByCity = Array.isArray(analytics.clicksByCity) ? analytics.clicksByCity : [];
  const clicksByContinent = Array.isArray(analytics.clicksByContinent)
    ? analytics.clicksByContinent
    : [];
  const clicksByTimezone = Array.isArray(analytics.clicksByTimezone)
    ? analytics.clicksByTimezone
    : [];

  // Tech & Bots breakdowns
  const clicksByDevice = Array.isArray(analytics.clicksByDevice) ? analytics.clicksByDevice : [];
  const clicksByDeviceVendor = Array.isArray(analytics.clicksByDeviceVendor)
    ? analytics.clicksByDeviceVendor
    : [];
  const clicksByOS = Array.isArray(analytics.clicksByOS) ? analytics.clicksByOS : [];
  const clicksByBrowser = Array.isArray(analytics.clicksByBrowser) ? analytics.clicksByBrowser : [];
  const clicksByInAppBrowser = Array.isArray(analytics.clicksByInAppBrowser)
    ? analytics.clicksByInAppBrowser
    : [];
  const clicksByProtocol = Array.isArray(analytics.clicksByProtocol)
    ? analytics.clicksByProtocol
    : [];
  const clicksByLanguage = formatLanguageEntries(analytics.clicksByLanguage);
  const clicksByBotCategory = Array.isArray(analytics.clicksByBotCategory)
    ? analytics.clicksByBotCategory
    : [];

  // Traffic & UTMs
  const clicksByChannel = Array.isArray(analytics.clicksByChannel) ? analytics.clicksByChannel : [];
  const clicksByReferrer = Array.isArray(analytics.clicksByReferrer)
    ? analytics.clicksByReferrer
    : [];
  const clicksByEntryType = Array.isArray(analytics.clicksByEntryType)
    ? analytics.clicksByEntryType
    : [];
  const clicksByUtmSource = Array.isArray(analytics.clicksByUtmSource)
    ? analytics.clicksByUtmSource
    : [];
  const clicksByUtmMedium = Array.isArray(analytics.clicksByUtmMedium)
    ? analytics.clicksByUtmMedium
    : [];
  const clicksByUtmCampaign = Array.isArray(analytics.clicksByUtmCampaign)
    ? analytics.clicksByUtmCampaign
    : [];
  const clicksByUtmTerm = Array.isArray(analytics.clicksByUtmTerm) ? analytics.clicksByUtmTerm : [];
  const clicksByUtmContent = Array.isArray(analytics.clicksByUtmContent)
    ? analytics.clicksByUtmContent
    : [];
  const utmMatrix = Array.isArray(analytics.utmMatrix) ? analytics.utmMatrix : [];

  // Routing & Individual extras
  const topLinks = isOverview && Array.isArray(analytics.topLinks) ? analytics.topLinks : [];
  const clicksByDeviceMatch = Array.isArray(analytics.clicksByDeviceMatch)
    ? analytics.clicksByDeviceMatch
    : [];
  const clicksByTimeMatch = Array.isArray(analytics.clicksByTimeMatch)
    ? analytics.clicksByTimeMatch
    : [];
  const recentClicks =
    !isOverview && Array.isArray(analytics.recentClicks) ? analytics.recentClicks : [];

  const activeSlug = url ? url.customAlias || url.shortId : shortId;
  const hasRoutingCard =
    clicksByDeviceMatch.length > 0 ||
    clicksByTimeMatch.length > 0 ||
    Boolean(url?.deviceRedirects?.enabled) ||
    Boolean(url?.timeRedirects?.enabled);

  // Section tabs definition
  const sectionTabs = [
    { id: 'overview', label: 'Overview', Icon: LayoutGrid },
    { id: 'traffic', label: 'Traffic & UTMs', Icon: Compass },
    { id: 'audience', label: 'Audience & Geo', Icon: Globe },
    { id: 'tech', label: 'Tech & Bots', Icon: Smartphone },
    { id: 'timing', label: 'Timing & Heatmap', Icon: Clock },
    ...(!isOverview ? [{ id: 'activity', label: 'Recent Activity', Icon: Activity }] : []),
  ];
  const effectiveSectionTab =
    isOverview && sectionTab === 'activity' ? 'overview' : sectionTab;

  // Geo sub-tab resolution
  const geoDataMap = {
    countries: {
      data: clicksByCountry,
      empty: 'No country data recorded in this period yet.',
    },
    regions: {
      data: clicksByRegion,
      empty: 'Region & state details appear as new clicks arrive.',
    },
    cities: {
      data: clicksByCity,
      empty: 'City-level data appears as new clicks arrive.',
    },
    continents: {
      data: clicksByContinent,
      empty: 'No continent data recorded in this period yet.',
    },
    timezones: {
      data: clicksByTimezone,
      empty: 'Visitor timezone data appears as new clicks arrive.',
    },
  };
  const activeGeoMeta = GEO_TABS.find((t) => t.id === geoTab) || GEO_TABS[0];
  const activeGeo = geoDataMap[geoTab] || geoDataMap.countries;
  const activeGeoTotal = activeGeo.data.reduce((s, e) => s + Number(e.count || 0), 0);

  // Tech donut sub-tab resolution
  const techDataMap = {
    device: { data: clicksByDevice, empty: 'No device category data recorded yet.' },
    vendor: {
      data: clicksByDeviceVendor,
      empty: 'Device brand data appears as new clicks arrive.',
    },
    os: { data: clicksByOS, empty: 'No operating system data recorded yet.' },
    browser: { data: clicksByBrowser, empty: 'No browser data recorded yet.' },
    language: { data: clicksByLanguage, empty: 'Language preferences appear as new clicks arrive.' },
  };
  const activeTech = techDataMap[techTab] || techDataMap.device;

  const isRetentionCapped = Boolean(meta.retentionClamped);
  const retentionDays = meta.retentionDays ?? null;
  const tierName = meta.tier || 'free';
  const totalClicksNum = Number(summary.totalClicks ?? (url?.clicks || 0));

  return (
    <div className="space-y-6 pb-10 min-w-0 max-w-full overflow-x-clip">
      {/* Header & Top Controls */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
              {shortId ? (
                <button
                  type="button"
                  onClick={() => handleSelectLink(null)}
                  className="inline-flex items-center gap-1.5 text-gray-400 hover:text-white transition-colors"
                >
                  <ArrowLeft size={14} aria-hidden="true" />
                  <span>All Links Analytics</span>
                </button>
              ) : (
                <Link
                  to="/dashboard/overview"
                  className="inline-flex items-center gap-1.5 text-gray-400 hover:text-white transition-colors"
                >
                  <ArrowLeft size={14} aria-hidden="true" />
                  <span>Dashboard Overview</span>
                </Link>
              )}
              <span className="text-gray-600">·</span>
              <PrivacyBadgeModal retentionDays={retentionDays} tier={tierName} />
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold text-white flex flex-wrap items-center gap-2 min-w-0">
              {isOverview ? (
                <span>Analytics Overview</span>
              ) : (
                <>
                  <span className="truncate">{url?.title || 'Link Analytics'}</span>
                  <span className="text-blue-400 font-mono text-xl sm:text-2xl">
                    /{activeSlug}
                  </span>
                </>
              )}
            </h1>
            {isOverview && (
              <p className="text-sm text-gray-400">
                Privacy-friendly click analytics and automatic insights across all your links
              </p>
            )}
          </div>

          {/* Link Switcher + Refresh + Export */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 shrink-0">
            <LinkSwitcherDropdown
              links={linksList}
              selectedShortId={shortId || null}
              selectedUrl={url}
              onSelect={handleSelectLink}
              userId={userId}
            />

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => fetchAnalytics({ force: true })}
                disabled={refreshing}
                aria-label="Refresh analytics"
                title="Refresh analytics"
                className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-medium text-gray-200 bg-white/5 hover:bg-white/10 border border-white/10 transition-colors disabled:opacity-60 min-h-[42px]"
              >
                <RefreshCw
                  size={15}
                  className={refreshing ? 'animate-spin text-blue-400' : ''}
                  aria-hidden="true"
                />
                <span className="sm:hidden lg:inline">Refresh</span>
              </button>

              <button
                type="button"
                onClick={handleExportCsv}
                disabled={exporting}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold text-white bg-white/5 hover:bg-white/10 border border-white/10 transition-colors disabled:opacity-50 min-h-[42px]"
              >
                {exporting ? (
                  <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Download size={15} aria-hidden="true" />
                )}
                <span>{exporting ? 'Exporting…' : 'Export CSV'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Individual Link Destination / Action Bar */}
        {!isOverview && url && (
          <div
            className="p-3.5 sm:p-4 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0"
            style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2 rounded-xl bg-blue-500/15 text-blue-400 shrink-0">
                <LinkIcon size={16} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-mono text-blue-300 truncate">
                    {getShortUrl(activeSlug).replace(/^https?:\/\//, '')}
                  </span>
                  {(url.isPasswordProtected || url.passwordHash) && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px] font-medium">
                      <Lock size={10} aria-hidden="true" /> Protected
                    </span>
                  )}
                </div>
                <a
                  href={sanitizeHref(url.originalUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-gray-400 hover:text-gray-200 truncate block mt-0.5"
                >
                  → {url.originalUrl}
                </a>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleCopyShortUrl(activeSlug)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-white bg-blue-600/90 hover:bg-blue-500 transition-colors"
              >
                {copiedSlug ? (
                  <>
                    <Check size={13} aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy size={13} aria-hidden="true" />
                    <span>Copy Link</span>
                  </>
                )}
              </button>
              <a
                href={sanitizeHref(getShortUrl(activeSlug))}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-gray-200 bg-white/5 hover:bg-white/10 border border-white/10 transition-colors"
              >
                <ExternalLink size={13} aria-hidden="true" />
                <span>Open</span>
              </a>
            </div>
          </div>
        )}

        {/* Filter Bar: Date Range Pills & Exclude Bots Switch */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div
            className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl self-start"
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
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all min-w-[40px] ${
                  range === opt.id
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-gray-400 hover:text-white hover:bg-white/5'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {refreshing && (
              <span className="inline-flex items-center gap-1.5 text-xs text-blue-400">
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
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
              <Bot size={14} aria-hidden="true" />
              <span>Exclude Bots</span>
              <span
                className={`inline-block w-2 h-2 rounded-full ${
                  excludeBots ? 'bg-purple-400' : 'bg-gray-600'
                }`}
              />
            </button>
          </div>
        </div>

        {/* Subtle Tier Retention Notice Banner */}
        {isRetentionCapped && retentionDays && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-4 py-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles size={14} className="text-amber-400 shrink-0" aria-hidden="true" />
              <span>
                Your <strong className="capitalize">{tierName}</strong> plan displays up to the last{' '}
                <strong>{retentionDays} days</strong> of analytics history.
              </span>
            </div>
            {tierName !== 'business' && (
              <Link
                to="/pricing"
                className="inline-flex items-center gap-1 font-semibold text-amber-300 hover:text-amber-200 underline underline-offset-2 shrink-0"
              >
                <span>Upgrade for longer retention</span>
                <ExternalLink size={12} aria-hidden="true" />
              </Link>
            )}
          </div>
        )}
      </div>

      {/* Main Content Container */}
      <div
        className={`space-y-6 transition-opacity duration-200 min-w-0 ${
          refreshing ? 'opacity-75' : 'opacity-100'
        }`}
      >
        {/* Always-Visible Executive Shell: KPI Grid + Smart Insights */}
        <AnalyticsKpiGrid
          summary={summary}
          isOverview={isOverview}
          excludeBots={excludeBots}
          url={url}
          range={range}
        />

        <AnalyticsInsightsPanel
          insights={insights}
          isOverview={isOverview}
          totalClicks={totalClicksNum}
        />

        {/* Scrollable Deep-Dive Section Tabs */}
        <div className="overflow-x-auto scrollbar-hide -mx-1 px-1">
          <div
            role="tablist"
            aria-label="Analytics sections"
            className="inline-flex items-center gap-1.5 p-1.5 rounded-2xl min-w-max"
            style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
          >
            {sectionTabs.map((tab) => {
              const isSelected = effectiveSectionTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setSectionTab(tab.id)}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all whitespace-nowrap ${
                    isSelected
                      ? 'bg-gradient-to-r from-blue-600 to-purple-600 text-white shadow-md shadow-blue-500/20'
                      : 'text-gray-400 hover:text-white hover:bg-white/5'
                  }`}
                >
                  <tab.Icon size={15} aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* ─── TAB 1: OVERVIEW ─────────────────────────────────────────────── */}
        {effectiveSectionTab === 'overview' && (
          <div className="space-y-6 min-w-0">
            {/* Primary Trend Chart */}
            <div
              className="p-5 sm:p-6 rounded-2xl min-w-0"
              style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="p-2 rounded-lg bg-blue-500/15 text-blue-400 shrink-0">
                    <Calendar size={18} aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-base sm:text-lg font-semibold text-white truncate">
                      Clicks &amp; Unique Visitors Over Time
                    </h2>
                    <p className="text-xs text-gray-400">Daily trend in {meta.tz || userTz}</p>
                  </div>
                </div>

                <div
                  className="inline-flex items-center gap-1 p-1 rounded-xl bg-white/5 border border-white/10 self-start sm:self-auto"
                  role="group"
                  aria-label="Trend chart display style"
                >
                  <button
                    type="button"
                    onClick={() => setTrendChartType('area')}
                    aria-pressed={trendChartType === 'area'}
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                      trendChartType === 'area'
                        ? 'bg-blue-600 text-white'
                        : 'text-gray-400 hover:text-white hover:bg-white/5'
                    }`}
                  >
                    <TrendingUp size={13} aria-hidden="true" />
                    <span>Area</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrendChartType('bar')}
                    aria-pressed={trendChartType === 'bar'}
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                      trendChartType === 'bar'
                        ? 'bg-blue-600 text-white'
                        : 'text-gray-400 hover:text-white hover:bg-white/5'
                    }`}
                  >
                    <BarChart3 size={13} aria-hidden="true" />
                    <span>Bars</span>
                  </button>
                </div>
              </div>

              <Suspense fallback={<ChartBarFallback />}>
                <ClickChart data={clicksByDate} chartType={trendChartType} />
              </Suspense>
            </div>

            {/* Complete View: Top Links + Traffic Snapshot | Individual: Traffic + Geo Snapshot */}
            {isOverview ? (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 min-w-0">
                <TopLinksCard
                  links={topLinks}
                  userId={userId}
                  onSelectLink={handleSelectLink}
                />
                <TrafficAttributionCard
                  clicksByChannel={clicksByChannel}
                  clicksByReferrer={clicksByReferrer}
                  clicksByEntryType={clicksByEntryType}
                  clicksByUtmSource={clicksByUtmSource}
                  clicksByUtmMedium={clicksByUtmMedium}
                  clicksByUtmCampaign={clicksByUtmCampaign}
                  clicksByUtmTerm={clicksByUtmTerm}
                  clicksByUtmContent={clicksByUtmContent}
                  utmMatrix={utmMatrix}
                />
              </div>
            ) : (
              <TrafficAttributionCard
                clicksByChannel={clicksByChannel}
                clicksByReferrer={clicksByReferrer}
                clicksByEntryType={clicksByEntryType}
                clicksByUtmSource={clicksByUtmSource}
                clicksByUtmMedium={clicksByUtmMedium}
                clicksByUtmCampaign={clicksByUtmCampaign}
                clicksByUtmTerm={clicksByUtmTerm}
                clicksByUtmContent={clicksByUtmContent}
                utmMatrix={utmMatrix}
              />
            )}

            {/* Quick Geo & Technology Snapshots */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 min-w-0">
              <div
                className="p-5 sm:p-6 rounded-2xl min-w-0"
                style={{
                  backgroundColor: 'var(--glass-bg)',
                  border: '1px solid var(--glass-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2 mb-4">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="p-2 rounded-lg bg-emerald-500/15 text-emerald-400 shrink-0">
                      <Globe size={18} aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold text-white truncate">Top Countries</h3>
                      <p className="text-xs text-gray-400">Geographic breakdown by country</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSectionTab('audience')}
                    className="text-xs font-medium text-emerald-300 hover:text-emerald-200 transition-colors shrink-0"
                  >
                    Full Geo →
                  </button>
                </div>
                <Suspense fallback={<HorizontalBarFallback />}>
                  <LocationChart
                    data={clicksByCountry}
                    labelMode="country"
                    barColor="#34d399"
                    emptyMessage="No country data recorded in this period yet."
                  />
                </Suspense>
              </div>

              <div
                className="p-5 sm:p-6 rounded-2xl min-w-0"
                style={{
                  backgroundColor: 'var(--glass-bg)',
                  border: '1px solid var(--glass-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2 mb-4">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="p-2 rounded-lg bg-purple-500/15 text-purple-400 shrink-0">
                      <Smartphone size={18} aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold text-white truncate">
                        Devices &amp; Tech Snapshot
                      </h3>
                      <p className="text-xs text-gray-400">Breakdown by device type</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSectionTab('tech')}
                    className="text-xs font-medium text-purple-300 hover:text-purple-200 transition-colors shrink-0"
                  >
                    Tech &amp; Bots →
                  </button>
                </div>
                <Suspense fallback={<DonutFallback />}>
                  <DeviceChart
                    data={clicksByDevice}
                    emptyMessage="No device category data recorded yet."
                  />
                </Suspense>
              </div>
            </div>

            {/* Smart Routing (Device + Time Match) if active or has matches */}
            {hasRoutingCard && (
              <SmartRoutingCard
                clicksByDeviceMatch={clicksByDeviceMatch}
                clicksByTimeMatch={clicksByTimeMatch}
                url={url}
              />
            )}

            {/* Individual Link Recent Activity Preview */}
            {!isOverview && (
              <div className="space-y-2">
                <RecentActivityFeed clicks={recentClicks} maxItems={6} compact={true} />
                {recentClicks.length > 6 && (
                  <div className="text-right">
                    <button
                      type="button"
                      onClick={() => setSectionTab('activity')}
                      className="text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors"
                    >
                      View all {recentClicks.length} recent clicks →
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ─── TAB 2: TRAFFIC & UTMs ───────────────────────────────────────── */}
        {effectiveSectionTab === 'traffic' && (
          <TrafficAttributionCard
            clicksByChannel={clicksByChannel}
            clicksByReferrer={clicksByReferrer}
            clicksByEntryType={clicksByEntryType}
            clicksByUtmSource={clicksByUtmSource}
            clicksByUtmMedium={clicksByUtmMedium}
            clicksByUtmCampaign={clicksByUtmCampaign}
            clicksByUtmTerm={clicksByUtmTerm}
            clicksByUtmContent={clicksByUtmContent}
            utmMatrix={utmMatrix}
            fullView={true}
          />
        )}

        {/* ─── TAB 3: AUDIENCE & GEO ───────────────────────────────────────── */}
        {effectiveSectionTab === 'audience' && (
          <div className="space-y-6 min-w-0">
            {/* Reach Summary Badges */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div
                className="p-4 rounded-2xl flex items-center gap-3 min-w-0"
                style={{
                  backgroundColor: 'var(--glass-bg)',
                  border: '1px solid var(--glass-border)',
                }}
              >
                <div className="p-2.5 rounded-xl bg-emerald-500/15 text-emerald-400 shrink-0">
                  <Globe size={18} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs text-gray-400">Countries Reached</p>
                  <p className="text-xl font-bold text-white font-mono">
                    {Number(insights?.audience?.countriesReached ?? clicksByCountry.length)}
                  </p>
                </div>
              </div>

              <div
                className="p-4 rounded-2xl flex items-center gap-3 min-w-0"
                style={{
                  backgroundColor: 'var(--glass-bg)',
                  border: '1px solid var(--glass-border)',
                }}
              >
                <div className="p-2.5 rounded-xl bg-purple-500/15 text-purple-400 shrink-0">
                  <MapPin size={18} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs text-gray-400">Continents Reached</p>
                  <p className="text-xl font-bold text-white font-mono">
                    {Number(insights?.audience?.continentsReached ?? clicksByContinent.length)}
                  </p>
                </div>
              </div>

              <div
                className="p-4 rounded-2xl flex items-center gap-3 min-w-0"
                style={{
                  backgroundColor: 'var(--glass-bg)',
                  border: '1px solid var(--glass-border)',
                }}
              >
                <div className="p-2.5 rounded-xl bg-blue-500/15 text-blue-400 shrink-0">
                  <Sparkles size={18} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs text-gray-400">Top Country</p>
                  <p className="text-base font-bold text-white truncate">
                    {insights?.audience?.topCountry
                      ? `${insights.audience.topCountry.name} (${insights.audience.topCountry.share}%)`
                      : clicksByCountry[0]
                        ? formatGeoItemLabel(clicksByCountry[0], 'country')
                        : '—'}
                  </p>
                </div>
              </div>
            </div>

            {/* 5-Way Geo Explorer */}
            <div
              className="p-5 sm:p-6 rounded-2xl min-w-0 space-y-5"
              style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
            >
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base sm:text-lg font-semibold text-white">
                    Geographic Breakdown
                  </h3>
                  <p className="text-xs text-gray-400">
                    Countries, regions/states, cities, continents &amp; visitor timezones
                  </p>
                </div>

                <div
                  className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-white/5 border border-white/10 self-start md:self-auto"
                  role="tablist"
                  aria-label="Geography granularity"
                >
                  {GEO_TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={geoTab === tab.id}
                      onClick={() => setGeoTab(tab.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                        geoTab === tab.id
                          ? 'bg-emerald-600 text-white'
                          : 'text-gray-400 hover:text-white hover:bg-white/5'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start min-w-0">
                <Suspense fallback={<HorizontalBarFallback />}>
                  <LocationChart
                    data={activeGeo.data}
                    labelMode={activeGeoMeta.mode}
                    barColor={activeGeoMeta.color}
                    emptyMessage={activeGeo.empty}
                  />
                </Suspense>

                {/* Ranked Share Bars */}
                <div className="space-y-3 min-w-0">
                  {activeGeo.data.length === 0 ? (
                    <p className="text-xs text-gray-500 py-8 text-center">{activeGeo.empty}</p>
                  ) : (
                    activeGeo.data.slice(0, 10).map((entry, idx) => {
                      const label = formatGeoItemLabel(entry, activeGeoMeta.mode);
                      const sub =
                        entry.country && (entry.city || entry.region) && entry.country !== 'Unknown'
                          ? formatGeoItemLabel({ _id: entry.country }, 'country')
                          : null;
                      const count = Number(entry.count || 0);
                      const share =
                        typeof entry.share === 'number'
                          ? entry.share
                          : activeGeoTotal > 0
                            ? Math.round((count / activeGeoTotal) * 1000) / 10
                            : 0;
                      return (
                        <div key={`${label}-${idx}`} className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="text-gray-200 font-medium truncate">
                              {label}
                              {sub && <span className="text-gray-500 ml-1.5">· {sub}</span>}
                            </span>
                            <span className="font-mono text-gray-400 shrink-0">
                              {count.toLocaleString()} ({share}%)
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-white/5 overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${Math.max(share, count > 0 ? 2 : 0)}%`,
                                backgroundColor: activeGeoMeta.color,
                              }}
                            />
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ─── TAB 4: TECH & BOTS ──────────────────────────────────────────── */}
        {effectiveSectionTab === 'tech' && (
          <div className="space-y-6 min-w-0">
            {/* Interactive Donut Explorer (lazy Recharts DeviceChart) */}
            <div
              className="p-5 sm:p-6 rounded-2xl min-w-0"
              style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
            >
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="p-2 rounded-lg bg-purple-500/15 text-purple-400 shrink-0">
                    <Smartphone size={18} aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base sm:text-lg font-semibold text-white truncate">
                      Technology Share Donut
                    </h3>
                    <p className="text-xs text-gray-400">
                      Compare devices, hardware brands, OS, browsers &amp; languages
                    </p>
                  </div>
                </div>

                <div
                  className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-white/5 border border-white/10 self-start md:self-auto"
                  role="tablist"
                  aria-label="Technology chart dimension"
                >
                  {TECH_DONUT_TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={techTab === tab.id}
                      onClick={() => setTechTab(tab.id)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                        techTab === tab.id
                          ? 'bg-purple-600 text-white shadow-sm'
                          : 'text-gray-400 hover:text-white hover:bg-white/5'
                      }`}
                    >
                      <tab.Icon size={12} aria-hidden="true" />
                      <span>{tab.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <Suspense fallback={<DonutFallback />}>
                <DeviceChart
                  data={activeTech.data}
                  emptyMessage={activeTech.empty}
                  centerLabel={techTab === 'language' ? 'tagged' : 'clicks'}
                />
              </Suspense>
            </div>

            {/* Full Tech, Hardware Brands, In-App Browsers, Connection Protocol & Bot Intelligence Grid */}
            <TechBotsSection
              clicksByDevice={clicksByDevice}
              clicksByDeviceVendor={clicksByDeviceVendor}
              clicksByOS={clicksByOS}
              clicksByBrowser={clicksByBrowser}
              clicksByInAppBrowser={clicksByInAppBrowser}
              clicksByProtocol={clicksByProtocol}
              clicksByLanguage={clicksByLanguage}
              clicksByBotCategory={clicksByBotCategory}
              audience={insights?.audience || null}
              engagement={insights?.engagement || null}
              excludeBots={excludeBots}
            />
          </div>
        )}

        {/* ─── TAB 5: TIMING & HEATMAP ─────────────────────────────────────── */}
        {effectiveSectionTab === 'timing' && (
          <div className="space-y-6 min-w-0">
            <div
              className="p-5 sm:p-6 rounded-2xl min-w-0"
              style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
            >
              <ActivityHeatmap
                activityMatrix={activityMatrix}
                timing={insights?.timing || null}
                tz={meta.tz || userTz}
              />
            </div>

            <div
              className="p-5 sm:p-6 rounded-2xl min-w-0"
              style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
            >
              <div className="flex items-center gap-2.5 mb-5">
                <div className="p-2 rounded-lg bg-indigo-500/15 text-indigo-400 shrink-0">
                  <Clock size={18} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base sm:text-lg font-semibold text-white truncate">
                    Hourly &amp; Day-of-Week Distribution
                  </h3>
                  <p className="text-xs text-gray-400">
                    Detailed bar breakdown across 24 hours and 7 days
                  </p>
                </div>
              </div>

              <Suspense fallback={<ChartBarFallback />}>
                <PeakActivityChart
                  clicksByHour={clicksByHour}
                  clicksByDayOfWeek={clicksByDayOfWeek}
                  tz={meta.tz || userTz}
                />
              </Suspense>
            </div>
          </div>
        )}

        {/* ─── TAB 6: RECENT ACTIVITY (INDIVIDUAL LINK ONLY) ───────────────── */}
        {effectiveSectionTab === 'activity' && !isOverview && (
          <div className="space-y-6 min-w-0">
            {hasRoutingCard && (
              <SmartRoutingCard
                clicksByDeviceMatch={clicksByDeviceMatch}
                clicksByTimeMatch={clicksByTimeMatch}
                url={url}
              />
            )}
            <RecentActivityFeed clicks={recentClicks} maxItems={20} />
          </div>
        )}
      </div>
    </div>
  );
};

export default AnalyticsPage;
