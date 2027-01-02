/**
 * Intent-based route chunk + API data prefetcher.
 *
 * - Prefetches both the lazy Vite chunk AND warms the SWR data cache ~150-300ms
 *   before a click completes (onMouseEnter / onFocus / onTouchStart).
 * - Automatically disabled on Save-Data or slow 2G connections to respect bandwidth.
 * - Deduplicates chunk imports so repeated hovers are O(1) no-ops.
 */

import api from '../api/axios';
import { fetchCachedQuery, userQueryKey } from './queryCache';

const warmedChunks = new Set();

export const shouldPrefetch = () => {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (!navigator.onLine) return false;
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (conn) {
    if (conn.saveData) return false;
    if (conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g') return false;
  }
  return true;
};

const ROUTE_CHUNK_LOADERS = {
  '/dashboard': () => import('../pages/OverviewPage'),
  '/dashboard/overview': () => import('../pages/OverviewPage'),
  '/dashboard/links': () => import('../pages/UserDashboard'),
  '/dashboard/analytics': () => import('../pages/AnalyticsPage'),
  '/dashboard/bio': () => import('../pages/dashboard/BioSettings'),
  '/dashboard/settings': () => import('../pages/SettingsPage'),
  '/pricing': () => import('../pages/PricingPage'),
  '/changelog': () => import('../pages/Changelog'),
  '/roadmap': () => import('../pages/Roadmap'),
  '/admin-console/overview': () => import('../pages/admin-console/AdminOverview'),
  '/admin-console/monitoring': () => import('../pages/admin-console/AdminMonitoring'),
  '/admin-console/users': () => import('../pages/admin-console/AdminUsers'),
  '/admin-console/links': () => import('../pages/admin-console/AdminLinks'),
  '/admin-console/subscriptions': () => import('../pages/admin-console/AdminSubscriptions'),
  '/admin-console/feedback': () => import('../pages/admin-console/AdminFeedback'),
  '/admin-console/changelog': () => import('../components/admin/ChangelogManager'),
  '/admin-console/devices': () => import('../pages/admin-console/DeviceManagement'),
  '/admin-console/settings': () => import('../pages/admin-console/AdminSettings'),
};

export const prefetchRouteChunk = (path) => {
  if (!shouldPrefetch() || !path) return;
  const normalized = path.split('?')[0];
  const loader = ROUTE_CHUNK_LOADERS[normalized];
  if (!loader || warmedChunks.has(normalized)) return;
  warmedChunks.add(normalized);
  void loader().catch(() => {
    warmedChunks.delete(normalized);
  });
};

/**
 * Prefetch both the route JS bundle and primary API payload for a dashboard/admin route.
 */
export const prefetchRoute = (path, { userId = null, isBioLocked = false } = {}) => {
  if (!shouldPrefetch() || !path) return;
  prefetchRouteChunk(path);

  if (!userId) return;
  const normalized = path.split('?')[0];

  if (normalized === '/dashboard' || normalized === '/dashboard/overview') {
    const key = userQueryKey(userId, 'overview-stats');
    void fetchCachedQuery(
      key,
      async () => {
        const { data } = await api.get('/url/overview-stats', { skipConnectionErrorModal: true });
        return data;
      },
      { staleTime: 20_000, persist: true }
    ).catch(() => {});
  } else if (normalized === '/dashboard/links') {
    const key = userQueryKey(userId, 'links:p1:l10');
    void fetchCachedQuery(
      key,
      async () => {
        const { data } = await api.get('/url/my-links?page=1&limit=10', {
          skipConnectionErrorModal: true,
        });
        return data;
      },
      { staleTime: 20_000, persist: true }
    ).catch(() => {});
  } else if (normalized === '/dashboard/analytics') {
    const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const key = userQueryKey(userId, `analytics:overview:30d:false:${userTz}`);
    void fetchCachedQuery(
      key,
      async () => {
        const { data } = await api.get('/analytics/overview', {
          params: { tz: userTz, range: '30d' },
          headers: { 'x-timezone': userTz },
          skipConnectionErrorModal: true,
        });
        return data;
      },
      { staleTime: 30_000, persist: true }
    ).catch(() => {});
  } else if (normalized === '/dashboard/bio' && !isBioLocked) {
    const key = userQueryKey(userId, 'bio:me');
    void fetchCachedQuery(
      key,
      async () => {
        const { data } = await api.get('/bio/me', { skipConnectionErrorModal: true });
        return data;
      },
      { staleTime: 30_000, persist: true }
    ).catch(() => {});
  } else if (normalized === '/dashboard/settings') {
    const key = userQueryKey(userId, 'profile');
    void fetchCachedQuery(
      key,
      async () => {
        const { data } = await api.get('/auth/me', { skipConnectionErrorModal: true });
        return data;
      },
      { staleTime: 30_000, persist: false }
    ).catch(() => {});
  } else if (normalized === '/admin-console/overview') {
    const key = userQueryKey(userId, 'admin:overview');
    void fetchCachedQuery(
      key,
      async () => {
        const [statsRes, usersRes, healthRes] = await Promise.all([
          api.get('/admin/stats', { skipConnectionErrorModal: true }),
          api.get('/admin/users', { skipConnectionErrorModal: true }),
          api.get('/health', { skipConnectionErrorModal: true }),
        ]);
        const usersData = usersRes.data.users || usersRes.data || [];
        return {
          stats: statsRes.data,
          recentUsers: usersData
            .toSorted((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
            .slice(0, 5),
          health: healthRes.data,
        };
      },
      { staleTime: 20_000, persist: false }
    ).catch(() => {});
  }
};

/**
 * Prefetch AnalyticsPage chunk + chart components + link analytics JSON on hover/focus.
 */
export const prefetchLinkAnalytics = (shortId, userId) => {
  if (!shouldPrefetch() || !shortId) return;
  prefetchRouteChunk('/dashboard/analytics');

  if (!warmedChunks.has('analytics-charts')) {
    warmedChunks.add('analytics-charts');
    void Promise.all([
      import('../components/charts/ClickChart'),
      import('../components/charts/DeviceChart'),
      import('../components/charts/LocationChart'),
    ]).catch(() => {
      warmedChunks.delete('analytics-charts');
    });
  }

  if (!userId) return;
  const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const key = userQueryKey(userId, `analytics:${shortId}:all:false:${userTz}`);
  void fetchCachedQuery(
    key,
    async () => {
      const { data } = await api.get(`/analytics/${shortId}`, {
        params: { tz: userTz, range: 'all' },
        headers: { 'x-timezone': userTz },
        skipConnectionErrorModal: true,
      });
      return data;
    },
    { staleTime: 30_000, persist: true }
  ).catch(() => {});
};

/**
 * Silently pre-warm the core dashboard route chunks during browser idle time
 * so subsequent tab switches are 0ms and unvisited tabs also work offline.
 */
export const scheduleDashboardPrewarm = ({ includeBio = true } = {}) => {
  if (!shouldPrefetch()) return;

  const coreRoutes = [
    '/dashboard/overview',
    '/dashboard/links',
    '/dashboard/analytics',
    '/dashboard/settings',
  ];
  if (includeBio) coreRoutes.push('/dashboard/bio');

  const pending = coreRoutes.filter((route) => !warmedChunks.has(route));
  if (pending.length === 0) return;

  const run = () => {
    if (!shouldPrefetch()) return;
    pending.forEach((route) => prefetchRouteChunk(route));
  };

  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(run, { timeout: 4000 });
  } else {
    setTimeout(run, 2500);
  }
};
