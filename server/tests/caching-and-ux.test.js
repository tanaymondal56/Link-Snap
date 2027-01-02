import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import { onRequest as bffOnRequest } from '../../client/functions/api/[[path]].js';
import {
    userQueryKey,
    getCachedQuery,
    getInflightQuery,
    setCachedQuery,
    mutateCachedQuery,
    invalidateQueryPrefix,
    fetchCachedQuery,
    clearQueryCache,
    registerSoftRefreshHandler,
    triggerSoftRefresh,
} from '../../client/src/utils/queryCache.js';

import User from '../models/User.js';
import Url from '../models/Url.js';
import Analytics from '../models/Analytics.js';
import { getPublicProfile } from '../controllers/bioController.js';
import { getOverviewStats } from '../controllers/urlController.js';
import { getUrlAnalytics } from '../controllers/analyticsController.js';

// ── Minimal mock helpers ────────────────────────────────────────────────────

const createMockStorage = () => {
    const store = new Map();
    return {
        get length() {
            return store.size;
        },
        key(index) {
            return Array.from(store.keys())[index] ?? null;
        },
        getItem(k) {
            return store.has(k) ? store.get(k) : null;
        },
        setItem(k, v) {
            store.set(String(k), String(v));
        },
        removeItem(k) {
            store.delete(String(k));
        },
        clear() {
            store.clear();
        },
        _keys() {
            return Array.from(store.keys());
        },
    };
};

const createMockRes = () => {
    const headers = new Map([
        ['cache-control', 'no-store, no-cache, must-revalidate, proxy-revalidate'],
        ['pragma', 'no-cache'],
        ['expires', '0'],
        ['surrogate-control', 'no-store'],
    ]);
    return {
        statusCode: 200,
        body: null,
        headers,
        setHeader(name, value) {
            headers.set(name.toLowerCase(), value);
        },
        getHeader(name) {
            return headers.get(name.toLowerCase());
        },
        removeHeader(name) {
            headers.delete(name.toLowerCase());
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
};

const createMockEdgeCache = () => {
    const store = new Map();
    return {
        async match(req) {
            const key = typeof req === 'string' ? req : req.url;
            const entry = store.get(key);
            return entry ? entry.clone() : undefined;
        },
        async put(req, res) {
            const key = typeof req === 'string' ? req : req.url;
            store.set(key, res.clone());
        },
        _size() {
            return store.size;
        },
        _keys() {
            return Array.from(store.keys());
        },
    };
};

// ── 1. Cloudflare Pages BFF Edge Cache & 304 Forwarding ─────────────────────

describe('Cloudflare Pages BFF Edge Cache (/api/bio & 304)', () => {
    const originalFetch = globalThis.fetch;
    const originalCaches = globalThis.caches;
    let mockCache;
    let fetchCalls;
    let pendingWaitUntil;

    const env = {
        CF_CLIENT_ID: 'test-cf-id',
        CF_CLIENT_SECRET: 'test-cf-secret',
        BFF_SECRET: 'test-bff-secret',
        API_BASE_URL: 'https://api.example.test',
    };

    const runBff = async (url, init = {}) => {
        pendingWaitUntil = [];
        const request = new Request(url, init);
        const res = await bffOnRequest({
            request,
            env,
            waitUntil: (p) => pendingWaitUntil.push(Promise.resolve(p)),
        });
        await Promise.all(pendingWaitUntil);
        return res;
    };

    beforeEach(() => {
        mockCache = createMockEdgeCache();
        fetchCalls = [];
        globalThis.caches = { default: mockCache };
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        if (originalCaches === undefined) {
            delete globalThis.caches;
        } else {
            globalThis.caches = originalCaches;
        }
    });

    it('edge-caches anonymous GET /api/bio/:username with case-insensitive cache keys', async () => {
        globalThis.fetch = async (req) => {
            fetchCalls.push(req);
            return new Response(JSON.stringify({ username: 'alice', displayName: 'Alice' }), {
                status: 200,
                headers: {
                    'Content-Type': 'application/json',
                    'Cache-Control': 'public, max-age=0, s-maxage=30, stale-while-revalidate=60',
                },
            });
        };

        const first = await runBff('https://lksnp.qzz.io/api/bio/Alice');
        assert.equal(first.status, 200);
        assert.equal(first.headers.get('X-Edge-Cache'), 'MISS');
        assert.equal(fetchCalls.length, 1);

        // Second request with different casing hits the same normalized cache key without hitting origin
        const second = await runBff('https://lksnp.qzz.io/api/bio/alice');
        assert.equal(second.status, 200);
        assert.equal(second.headers.get('X-Edge-Cache'), 'HIT');
        assert.equal(fetchCalls.length, 1);
        assert.deepEqual(await second.json(), { username: 'alice', displayName: 'Alice' });
    });

    it('never edge-caches /api/bio/me or /api/bio/toggle', async () => {
        globalThis.fetch = async (req) => {
            fetchCalls.push(req);
            return new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: {
                    'Content-Type': 'application/json',
                    'Cache-Control': 'public, max-age=60',
                },
            });
        };

        const meRes = await runBff('https://lksnp.qzz.io/api/bio/me');
        assert.equal(meRes.headers.get('X-Edge-Cache'), null);
        const toggleRes = await runBff('https://lksnp.qzz.io/api/bio/toggle');
        assert.equal(toggleRes.headers.get('X-Edge-Cache'), null);
        assert.equal(mockCache._size(), 0);
        assert.equal(fetchCalls.length, 2);
    });

    it('bypasses edge cache and sets private no-cache headers for signed-in owner bio previews', async () => {
        globalThis.fetch = async (req) => {
            fetchCalls.push(req);
            return new Response(JSON.stringify({ username: 'alice', bio: 'Fresh edit' }), {
                status: 200,
                headers: {
                    'Content-Type': 'application/json',
                    'Cache-Control': 'public, max-age=0, s-maxage=30, stale-while-revalidate=60',
                },
            });
        };

        // Prime cache with an anonymous visitor first
        await runBff('https://lksnp.qzz.io/api/bio/alice');
        assert.equal(mockCache._size(), 1);
        assert.equal(fetchCalls.length, 1);

        // Signed-in owner with access_token cookie MUST bypass edge cache and get private no-cache
        const ownerRes = await runBff('https://lksnp.qzz.io/api/bio/alice', {
            headers: { Cookie: 'access_token=fake-jwt-token' },
        });
        assert.equal(fetchCalls.length, 2);
        assert.equal(ownerRes.headers.get('X-Edge-Cache'), 'BYPASS');
        assert.equal(ownerRes.headers.get('Cache-Control'), 'private, no-cache, must-revalidate');
    });

    it('never writes 404, Set-Cookie, or private responses into Cloudflare Cache API', async () => {
        let mode = '404';
        globalThis.fetch = async () => {
            if (mode === '404') {
                return new Response(JSON.stringify({ message: 'Profile not found' }), {
                    status: 404,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            return new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: {
                    'Content-Type': 'application/json',
                    'Cache-Control': 'public, s-maxage=30',
                    'Set-Cookie': 'session=abc; HttpOnly',
                },
            });
        };

        const notFound = await runBff('https://lksnp.qzz.io/api/bio/ghostuser');
        assert.equal(notFound.status, 404);
        assert.equal(notFound.headers.get('X-Edge-Cache'), 'BYPASS');
        assert.equal(mockCache._size(), 0);

        mode = 'cookie';
        const withCookie = await runBff('https://lksnp.qzz.io/api/bio/alice');
        assert.equal(withCookie.status, 200);
        assert.equal(withCookie.headers.get('X-Edge-Cache'), 'BYPASS');
        assert.equal(mockCache._size(), 0);
    });

    it('forwards If-None-Match and returns null-body 304 Not Modified cleanly', async () => {
        let seenIfNoneMatch = null;
        globalThis.fetch = async (req) => {
            seenIfNoneMatch = req.headers.get('if-none-match');
            return new Response(null, {
                status: 304,
                headers: {
                    ETag: 'W/"abc-123"',
                    'Cache-Control': 'private, no-cache, must-revalidate',
                },
            });
        };

        const res = await runBff('https://lksnp.qzz.io/api/url/overview-stats', {
            headers: { 'If-None-Match': 'W/"abc-123"' },
        });
        assert.equal(seenIfNoneMatch, 'W/"abc-123"');
        assert.equal(res.status, 304);
        assert.equal(res.body, null);
        assert.equal(res.headers.get('ETag'), 'W/"abc-123"');
    });
});

// ── 2. Server HTTP Cache-Control & ETag Revalidation Headers ────────────────

describe('Backend HTTP Cache-Control & ETag headers', () => {
    const originalUserFindOne = User.findOne;
    const originalUrlAggregate = Url.aggregate;
    const originalUrlFindOne = Url.findOne;
    const originalAnalyticsAggregate = Analytics.aggregate;

    afterEach(() => {
        User.findOne = originalUserFindOne;
        Url.aggregate = originalUrlAggregate;
        Url.findOne = originalUrlFindOne;
        Analytics.aggregate = originalAnalyticsAggregate;
    });

    it('getPublicProfile sets public edge-cache headers on 200 and preserves no-store on 404', async () => {
        // 200 OK path
        User.findOne = () => ({
            select() {
                return this;
            },
            populate() {
                return this;
            },
            async lean() {
                return {
                    username: 'edgebio',
                    isActive: true,
                    firstName: 'Edge',
                    bioPage: { isEnabled: true, displayName: 'Edge Bio', bio: 'Hello', pinnedLinks: [] },
                    subscription: { tier: 'pro', status: 'active' },
                };
            },
        });

        const okRes = createMockRes();
        await getPublicProfile({ params: { username: 'edgebio' } }, okRes);
        assert.equal(okRes.statusCode, 200);
        assert.equal(
            okRes.getHeader('cache-control'),
            'public, max-age=0, s-maxage=30, stale-while-revalidate=60'
        );
        assert.equal(okRes.getHeader('pragma'), undefined);
        assert.equal(okRes.getHeader('expires'), undefined);
        assert.equal(okRes.getHeader('surrogate-control'), undefined);

        // 404 Not Found path keeps strict no-store
        User.findOne = () => ({
            select() {
                return this;
            },
            populate() {
                return this;
            },
            async lean() {
                return null;
            },
        });

        const missingRes = createMockRes();
        await getPublicProfile({ params: { username: 'missingbio' } }, missingRes);
        assert.equal(missingRes.statusCode, 404);
        assert.match(missingRes.getHeader('cache-control'), /no-store/);
    });

    it('getOverviewStats sets private no-cache with Surrogate-Control: no-store for ETag 304', async () => {
        Url.aggregate = async () => [
            {
                summary: [{ totalLinks: 3, totalClicks: 42, linksThisMonth: 1, clicksThisMonth: 10 }],
                recentLinks: [],
                topLinks: [],
            },
        ];

        const res = createMockRes();
        const userId = new mongoose.Types.ObjectId();
        await getOverviewStats({ user: { _id: userId } }, res, (err) => {
            throw err;
        });

        assert.equal(res.statusCode, 200);
        assert.equal(res.getHeader('cache-control'), 'private, no-cache, must-revalidate');
        assert.equal(res.getHeader('surrogate-control'), 'no-store');
        assert.equal(res.getHeader('pragma'), undefined);
        assert.equal(res.getHeader('expires'), undefined);
        assert.equal(res.body.stats.totalLinks, 3);
    });

    it('getUrlAnalytics sets private no-cache with Surrogate-Control: no-store for ETag 304', async () => {
        const userId = new mongoose.Types.ObjectId();
        const urlId = new mongoose.Types.ObjectId();

        Url.findOne = () => ({
            populate() {
                return this;
            },
            async lean() {
                return {
                    _id: urlId,
                    shortId: 'abc123',
                    originalUrl: 'https://example.com',
                    createdBy: userId,
                    clicks: 5,
                };
            },
        });

        Analytics.aggregate = async () => [
            {
                clicksByDate: [],
                clicksByDevice: [],
                clicksByLocation: [],
                clicksByBrowser: [],
                clicksByDeviceMatch: [],
                clicksByReferrer: [],
            },
        ];

        const res = createMockRes();
        await getUrlAnalytics(
            {
                params: { shortId: 'abc123' },
                query: { range: '7d', tz: 'UTC' },
                headers: {},
                user: { _id: userId, role: 'user', subscription: { tier: 'pro', status: 'active' } },
            },
            res
        );

        assert.equal(res.statusCode, 200);
        assert.equal(res.getHeader('cache-control'), 'private, no-cache, must-revalidate');
        assert.equal(res.getHeader('surrogate-control'), 'no-store');
        assert.equal(res.getHeader('pragma'), undefined);
        assert.equal(res.getHeader('expires'), undefined);
        assert.ok(res.body.analytics);
    });
});

// ── 3. Client User-Scoped SWR Query Cache & Soft Refresh ────────────────────

describe('Client SWR queryCache (isolation, LRU, quota, singleflight, soft-refresh)', () => {
    const originalStorage = globalThis.localStorage;
    let mockStorage;

    beforeEach(() => {
        mockStorage = createMockStorage();
        Object.defineProperty(globalThis, 'localStorage', {
            value: mockStorage,
            configurable: true,
            writable: true,
        });
        clearQueryCache();
    });

    afterEach(() => {
        clearQueryCache();
        if (originalStorage === undefined) {
            delete globalThis.localStorage;
        } else {
            Object.defineProperty(globalThis, 'localStorage', {
                value: originalStorage,
                configurable: true,
                writable: true,
            });
        }
    });

    it('isolates cache keys per user and wipes only ls_qc_v1:* keys on clearQueryCache', () => {
        mockStorage.setItem('ls_auth_user', '{"username":"alice"}');
        mockStorage.setItem('ls_client_cache_epoch', '3');

        const keyA = userQueryKey('userA', 'overview-stats');
        const keyB = userQueryKey('userB', 'overview-stats');
        assert.notEqual(keyA, keyB);
        assert.equal(userQueryKey(null, 'overview-stats'), null);

        setCachedQuery(keyA, { totalLinks: 10 }, { persist: true });
        setCachedQuery(keyB, { totalLinks: 99 }, { persist: true });

        assert.deepEqual(getCachedQuery(keyA).data, { totalLinks: 10 });
        assert.deepEqual(getCachedQuery(keyB).data, { totalLinks: 99 });

        clearQueryCache();

        assert.equal(getCachedQuery(keyA, { persist: true }), null);
        assert.equal(getCachedQuery(keyB, { persist: true }), null);
        // Unrelated app keys remain untouched
        assert.equal(mockStorage.getItem('ls_auth_user'), '{"username":"alice"}');
        assert.equal(mockStorage.getItem('ls_client_cache_epoch'), '3');
    });

    it('enforces max-20 persisted localStorage LRU quota and 200KB per-entry size cap', () => {
        mockStorage.setItem('unrelated_key', 'keep-me');

        // Oversized entry (> 200KB) is stored in L1 memory but skipped in localStorage
        const hugeKey = userQueryKey('u1', 'huge');
        setCachedQuery(hugeKey, { blob: 'x'.repeat(210 * 1024) }, { persist: true });
        assert.equal(mockStorage.getItem(`ls_qc_v1:${hugeKey}`), null);

        // Write 25 persisted entries -> localStorage must stay capped at <= 20 ls_qc_v1:* keys
        for (let i = 0; i < 25; i++) {
            setCachedQuery(userQueryKey('u1', `item:${i}`), { idx: i }, { persist: true });
        }

        const persistedQcKeys = mockStorage._keys().filter((k) => k.startsWith('ls_qc_v1:'));
        assert.equal(persistedQcKeys.length, 20);
        assert.equal(mockStorage.getItem('unrelated_key'), 'keep-me');
    });

    it('hydrates persisted L2 entries as stale:true so online views revalidate in background', () => {
        const key = userQueryKey('u1', 'bio:me');
        mockStorage.setItem(
            `ls_qc_v1:${key}`,
            JSON.stringify({ data: { displayName: 'Offline Bio' }, updatedAt: Date.now() - 5000 })
        );

        const hydrated = getCachedQuery(key, { persist: true });
        assert.deepEqual(hydrated.data, { displayName: 'Offline Bio' });
        assert.equal(hydrated.stale, true);
    });

    it('coalesces concurrent fetchCachedQuery calls via singleflight and exposes getInflightQuery', async () => {
        const key = userQueryKey('u1', 'links:p1:l10');
        let calls = 0;

        const fetcher = async () => {
            calls++;
            await new Promise((r) => setTimeout(r, 25));
            return { urls: [{ _id: '1' }], callCount: calls };
        };

        const p1 = fetchCachedQuery(key, fetcher, { staleTime: 20_000, persist: true });
        const inflight = getInflightQuery(key);
        assert.ok(inflight, 'expected active inflight promise while fetch is running');

        const results = await Promise.all([
            p1,
            inflight,
            fetchCachedQuery(key, fetcher, { staleTime: 20_000, persist: true }),
            fetchCachedQuery(key, fetcher, { staleTime: 20_000, persist: true }),
        ]);

        assert.equal(calls, 1);
        assert.equal(getInflightQuery(key), null);
        results.forEach((r) => assert.equal(r.callCount, 1));

        // Fresh hit within staleTime does not re-invoke fetcher
        const fresh = await fetchCachedQuery(key, fetcher, { staleTime: 20_000 });
        assert.equal(calls, 1);
        assert.equal(fresh.callCount, 1);

        // force: true bypasses staleTime
        const forced = await fetchCachedQuery(key, fetcher, { staleTime: 20_000, force: true });
        assert.equal(calls, 2);
        assert.equal(forced.callCount, 2);
    });

    it('supports optimistic mutateCachedQuery rollback and invalidateQueryPrefix SWR marking', () => {
        const key = userQueryKey('u1', 'links:p1:l10');
        setCachedQuery(key, { urls: [{ _id: 'a' }, { _id: 'b' }] });

        const prev = mutateCachedQuery(key, (curr) => ({
            urls: curr.urls.filter((x) => x._id !== 'a'),
        }));
        assert.equal(prev.urls.length, 2);
        assert.equal(getCachedQuery(key).data.urls.length, 1);

        // Rollback
        setCachedQuery(key, prev);
        assert.equal(getCachedQuery(key).data.urls.length, 2);

        // Invalidate keeps data for 0ms SWR render while marking stale
        invalidateQueryPrefix(':links:');
        const entry = getCachedQuery(key);
        assert.equal(entry.stale, true);
        assert.equal(entry.data.urls.length, 2);
    });

    it('coordinates soft pull-to-refresh handlers and returns false when none registered', async () => {
        assert.equal(await triggerSoftRefresh(), false);

        const key = userQueryKey('u1', 'overview-stats');
        setCachedQuery(key, { totalClicks: 1 });
        assert.equal(getCachedQuery(key).stale, false);

        let refreshed = false;
        const unregister = registerSoftRefreshHandler(async () => {
            await new Promise((r) => setTimeout(r, 10));
            refreshed = true;
        });

        const handled = await triggerSoftRefresh();
        assert.equal(handled, true);
        assert.equal(refreshed, true);
        assert.equal(getCachedQuery(key).stale, true);

        unregister();
        assert.equal(await triggerSoftRefresh(), false);
    });
});
