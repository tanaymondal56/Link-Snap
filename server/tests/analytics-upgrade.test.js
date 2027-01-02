import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import Analytics, { ANALYTICS_MAX_TTL_DAYS, ANALYTICS_MAX_TTL_SECONDS } from '../models/Analytics.js';
import Url from '../models/Url.js';
import analyticsRoutes from '../routes/analyticsRoutes.js';
import { onRequest as shortIdEdgeOnRequest } from '../../client/functions/[[shortId]].js';
import { onRequest as apiBffOnRequest } from '../../client/functions/api/[[path]].js';
import {
    isPrivacyRestrictedRequest,
    computeVisitorHash,
    extractPrimaryLanguage,
    resolveContinentName,
    inferContinentFromCountry,
    normalizeHttpProtocol,
    parseClientHintPlatform,
    detectInAppBrowser,
    classifyBotCategory,
    detectEntryType,
    sanitizeTimeMatchType,
    deriveTrafficChannel,
    sanitizeUtmValue,
    extractUtmParams,
    sanitizeGeoHeader,
    sanitizeTimezoneHeader,
    buildAnalyticsRecord,
} from '../services/analyticsService.js';
import {
    getOverviewAnalytics,
    exportOverviewAnalyticsCsv,
    getUrlAnalytics,
    exportUrlAnalyticsCsv,
    computePreviousPeriodWindow,
    computeGrowthPercent,
    formatClicksByHour,
    formatClicksByDayOfWeek,
    formatActivityMatrix,
    formatHourWindow,
    attachShares,
    buildAnalyticsInsights,
    resolveRetentionPolicy,
    resolveValidTimezone,
} from '../controllers/analyticsController.js';

const hasIndexWithKeys = (schema, expectedKeys) => {
    const expectedEntries = Object.entries(expectedKeys);
    return schema.indexes().some(([fields]) => {
        const entries = Object.entries(fields);
        if (entries.length !== expectedEntries.length) return false;
        return expectedEntries.every(([k, v], idx) => entries[idx][0] === k && entries[idx][1] === v);
    });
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
        send(payload) {
            this.body = payload;
            return this;
        },
    };
};

// ── 1. Analytics Schema Privacy & Index Integrity ───────────────────────────

describe('Analytics model privacy-by-design schema & indexes', () => {
    it('strictly forbids raw ip and userAgent paths in Analytics schema', () => {
        assert.equal(Analytics.schema.path('ip'), undefined, 'raw ip must not exist in Analytics schema');
        assert.equal(Analytics.schema.path('userAgent'), undefined, 'raw userAgent must not exist in Analytics schema');

        // Required privacy-safe fields exist (Round 1 + Round 2)
        const expectedPaths = [
            'urlId', 'ownerId', 'timestamp', 'visitorHash', 'privacyRestricted',
            'browser', 'os', 'device', 'deviceVendor', 'inAppBrowser', 'language',
            'continent', 'country', 'region', 'city', 'timezone',
            'deviceMatchType', 'timeMatchType', 'entryType', 'referrer', 'channel',
            'utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent',
            'isBot', 'botCategory',
        ];
        for (const p of expectedPaths) {
            assert.ok(Analytics.schema.path(p), `expected schema path "${p}" to exist`);
        }
    });

    it('defines compound urlId+timestamp, ownerId+timestamp, and <=730d TTL indexes', () => {
        assert.equal(hasIndexWithKeys(Analytics.schema, { urlId: 1, timestamp: -1 }), true);
        assert.equal(hasIndexWithKeys(Analytics.schema, { ownerId: 1, timestamp: -1 }), true);

        const ttlEntry = Analytics.schema
            .indexes()
            .find(([fields, opts]) => fields.timestamp === 1 && typeof opts.expireAfterSeconds === 'number');
        assert.ok(ttlEntry, 'expected TTL index on timestamp');
        assert.equal(ttlEntry[1].expireAfterSeconds, ANALYTICS_MAX_TTL_SECONDS);
        assert.equal(ANALYTICS_MAX_TTL_DAYS, 730);
    });
});

// ── 2. Privacy-Preserving Click Collection Helpers ──────────────────────────

describe('Privacy-preserving click collection & attribution helpers', () => {
    it('computes daily-rotating, publisher-scoped, non-reversible HMAC visitor hashes', () => {
        const day1 = new Date('2027-01-02T09:00:00.000Z');
        const day1Later = new Date('2027-01-02T22:45:00.000Z');
        const day2 = new Date('2027-01-03T00:05:00.000Z');

        const h1 = computeVisitorHash({
            rawIp: '203.0.113.42',
            device: 'Mobile',
            os: 'iOS',
            browser: 'Safari',
            scopeId: 'owner-1',
            date: day1,
        });
        const h1SameDay = computeVisitorHash({
            rawIp: '203.0.113.42',
            device: 'Mobile',
            os: 'iOS',
            browser: 'Safari',
            scopeId: 'owner-1',
            date: day1Later,
        });
        const h2NextDay = computeVisitorHash({
            rawIp: '203.0.113.42',
            device: 'Mobile',
            os: 'iOS',
            browser: 'Safari',
            scopeId: 'owner-1',
            date: day2,
        });
        const hOtherPublisher = computeVisitorHash({
            rawIp: '203.0.113.42',
            device: 'Mobile',
            os: 'iOS',
            browser: 'Safari',
            scopeId: 'owner-2',
            date: day1,
        });

        assert.match(h1, /^[a-f0-9]{32}$/);
        assert.equal(h1, h1SameDay, 'same visitor on same UTC day must yield identical hash');
        assert.notEqual(h1, h2NextDay, 'hash must rotate across UTC midnight');
        assert.notEqual(h1, hOtherPublisher, 'hash must not be linkable across different publishers');
        assert.ok(!h1.includes('203.0.113.42'));
        assert.equal(computeVisitorHash({ rawIp: 'unknown', scopeId: 'owner-1' }), null);
        assert.equal(computeVisitorHash({ rawIp: '', scopeId: 'owner-1' }), null);
    });

    it('detects Sec-GPC: 1 and DNT: 1 headers accurately', () => {
        assert.equal(isPrivacyRestrictedRequest({ headers: { 'sec-gpc': '1' } }), true);
        assert.equal(isPrivacyRestrictedRequest({ headers: { dnt: '1' } }), true);
        assert.equal(isPrivacyRestrictedRequest({ headers: { 'sec-gpc': '0', dnt: '0' } }), false);
        assert.equal(isPrivacyRestrictedRequest({ headers: {} }), false);
    });

    it('extracts only primary BCP-47 language subtags and maps continents safely', () => {
        assert.equal(extractPrimaryLanguage('en-US,en;q=0.9,hi;q=0.8'), 'en');
        assert.equal(extractPrimaryLanguage('hi-IN,hi;q=0.9'), 'hi');
        assert.equal(extractPrimaryLanguage('zh-Hans-CN;q=1'), 'zh');
        assert.equal(extractPrimaryLanguage('*'), null);
        assert.equal(extractPrimaryLanguage(''), null);
        assert.equal(extractPrimaryLanguage('<script>alert(1)</script>'), null);

        assert.equal(resolveContinentName('AS'), 'Asia');
        assert.equal(resolveContinentName('eu'), 'Europe');
        assert.equal(resolveContinentName('NA'), 'North America');
        assert.equal(resolveContinentName('XX'), null);
        assert.equal(resolveContinentName(null), null);
    });

    it('detects coarse in-app browsers, bot categories, entry types, and timeMatchType', () => {
        assert.equal(detectInAppBrowser('Mozilla/5.0 (iPhone) Mobile/15E148 Instagram 310.0'), 'instagram');
        assert.equal(detectInAppBrowser('Mozilla/5.0 ByteDanceWebview/1.0 TikTok'), 'tiktok');
        assert.equal(detectInAppBrowser('Mozilla/5.0 [FBAN/FBIOS;FBAV/440.0]'), 'facebook');
        assert.equal(detectInAppBrowser('Mozilla/5.0 LinkedInApp/9.28'), 'linkedin');
        assert.equal(detectInAppBrowser('WhatsApp/2.24.1'), 'whatsapp');
        assert.equal(detectInAppBrowser('Mozilla/5.0 Telegram/10.0'), 'telegram');
        assert.equal(detectInAppBrowser('Mozilla/5.0 Twitter for iPhone'), 'x');
        assert.equal(detectInAppBrowser('Mozilla/5.0 Snapchat/12.0'), 'snapchat');
        assert.equal(detectInAppBrowser('Mozilla/5.0 Reddit/2026'), 'reddit');
        assert.equal(detectInAppBrowser('Mozilla/5.0 Line/14.1'), 'line');
        assert.equal(detectInAppBrowser('Mozilla/5.0 MicroMessenger/8.0'), 'wechat');
        assert.equal(detectInAppBrowser('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36'), 'standalone');

        assert.equal(classifyBotCategory('facebookexternalhit/1.1', true), 'social_preview');
        assert.equal(classifyBotCategory('Twitterbot/1.0', true), 'social_preview');
        assert.equal(classifyBotCategory('Slackbot-LinkExpanding 1.0', true), 'social_preview');
        assert.equal(classifyBotCategory('Googlebot/2.1', true), 'search_crawler');
        assert.equal(classifyBotCategory('DuckDuckBot/1.0', true), 'search_crawler');
        assert.equal(classifyBotCategory('UptimeRobot/2.0', true), 'monitoring');
        assert.equal(classifyBotCategory('kube-probe/1.36', true), 'monitoring');
        assert.equal(classifyBotCategory('curl/8.5.0', true), 'scraper_other');
        assert.equal(classifyBotCategory('Googlebot/2.1', false), null);

        assert.equal(detectEntryType({ query: {} }, { isPasswordUnlocked: true }), 'password');
        assert.equal(detectEntryType({ query: { confirm_token: 'abc' } }), 'preview');
        assert.equal(detectEntryType({ query: {} }, { rawReferer: 'https://lksnp.qzz.io/abc123+' }), 'preview');
        assert.equal(detectEntryType({ query: { src: 'qr' } }), 'qr');
        assert.equal(detectEntryType({ query: {} }, { utms: { utmMedium: 'qr' } }), 'qr');
        assert.equal(detectEntryType({ query: {} }, { rawReferer: 'https://lksnp.qzz.io/u/alice' }), 'bio');
        assert.equal(detectEntryType({ query: { src: 'bio' } }), 'bio');
        assert.equal(detectEntryType({ query: {} }), 'redirect');

        assert.equal(sanitizeTimeMatchType('  Business Hours <script>  '), 'Business Hours script');
        assert.equal(sanitizeTimeMatchType(''), null);
    });

    it('derives traffic channels from UTM medium/source and referrer domains', () => {
        assert.equal(deriveTrafficChannel('direct'), 'direct');
        assert.equal(deriveTrafficChannel(''), 'direct');
        assert.equal(deriveTrafficChannel('t.co'), 'social');
        assert.equal(deriveTrafficChannel('l.instagram.com'), 'social');
        assert.equal(deriveTrafficChannel('old.reddit.com'), 'social');
        assert.equal(deriveTrafficChannel('google.co.in'), 'search');
        assert.equal(deriveTrafficChannel('duckduckgo.com'), 'search');
        assert.equal(deriveTrafficChannel('mail.google.com'), 'email');
        assert.equal(deriveTrafficChannel('substack.com'), 'email');
        assert.equal(deriveTrafficChannel('github.com'), 'referral');
        assert.equal(deriveTrafficChannel('direct', 'newsletter', 'weekly'), 'email');
        assert.equal(deriveTrafficChannel('direct', 'paid-social', 'x'), 'social');
        assert.equal(deriveTrafficChannel('direct', 'cpc', 'google'), 'search');
    });

    it('sanitizes UTM values, rejects email PII, caps length, and ignores ad click IDs', () => {
        assert.equal(sanitizeUtmValue('  <script>launch</script>  '), 'scriptlaunch/script');
        assert.equal(sanitizeUtmValue('user@example.com'), null);
        assert.equal(sanitizeUtmValue('a'.repeat(150)).length, 100);

        const utms = extractUtmParams(
            {
                query: {
                    utm_source: 'twitter',
                    utm_campaign: 'spring_2027',
                    fbclid: 'secret-ad-id',
                    gclid: 'google-click-id',
                },
            },
            'https://example.com/landing?utm_source=fallback&utm_medium=social&utm_content=hero'
        );
        assert.deepEqual(utms, {
            utmSource: 'twitter',
            utmMedium: 'social',
            utmCampaign: 'spring_2027',
            utmTerm: null,
            utmContent: 'hero',
        });
    });

    it('sanitizes CF geo and timezone headers safely', () => {
        assert.equal(sanitizeGeoHeader('S%C3%A3o%20Paulo'), 'São Paulo');
        assert.equal(sanitizeGeoHeader('Unknown'), null);
        assert.equal(sanitizeGeoHeader('XX'), null);
        assert.equal(sanitizeTimezoneHeader('Asia/Kolkata'), 'Asia/Kolkata');
        assert.equal(sanitizeTimezoneHeader('Invalid/Zone'), null);
        assert.equal(sanitizeTimezoneHeader('UTC; DROP TABLE'), null);
    });

    it('buildAnalyticsRecord captures expanded privacy-safe metrics and honors Sec-GPC/DNT (omitting deviceVendor)', () => {
        const urlId = new mongoose.Types.ObjectId();
        const ownerId = new mongoose.Types.ObjectId();
        const fixedNow = new Date('2027-01-02T14:30:00.000Z');

        const normalReq = {
            realUserIP: '198.51.100.25',
            headers: {
                'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 310.0',
                'cf-ipcontinent': 'AS',
                'cf-ipcountry': 'IN',
                'cf-region': 'Maharashtra',
                'cf-ipcity': 'Mumbai',
                'cf-timezone': 'Asia/Kolkata',
                'accept-language': 'hi-IN,hi;q=0.9,en-US;q=0.8',
                referer: 'https://lksnp.qzz.io/u/secretuser?token=abc',
            },
            query: { utm_source: 'x', utm_campaign: 'launch' },
        };

        const normalDoc = buildAnalyticsRecord(urlId, normalReq, {
            ownerId,
            deviceMatchType: 'time_redirect',
            timeMatchType: 'Business Hours',
            isBot: false,
            now: fixedNow,
        });

        assert.equal(normalDoc.ip, undefined, 'must never include raw ip');
        assert.equal(normalDoc.userAgent, undefined, 'must never include raw userAgent');
        assert.equal(normalDoc.ownerId, String(ownerId));
        assert.equal(normalDoc.privacyRestricted, false);
        assert.match(normalDoc.visitorHash, /^[a-f0-9]{32}$/);
        assert.equal(normalDoc.continent, 'Asia');
        assert.equal(normalDoc.country, 'India');
        assert.equal(normalDoc.region, 'Maharashtra');
        assert.equal(normalDoc.city, 'Mumbai');
        assert.equal(normalDoc.timezone, 'Asia/Kolkata');
        assert.equal(normalDoc.language, 'hi');
        assert.equal(normalDoc.deviceVendor, 'Apple');
        assert.equal(normalDoc.inAppBrowser, 'instagram');
        assert.equal(normalDoc.entryType, 'bio');
        // Bio username/path MUST NOT be persisted in referrer
        assert.equal(normalDoc.referrer, 'lksnp.qzz.io');
        assert.ok(!normalDoc.referrer.includes('secretuser'));
        assert.equal(normalDoc.timeMatchType, 'Business Hours');
        assert.equal(normalDoc.botCategory, null);

        // Sec-GPC: 1 request MUST omit visitorHash, city, region, timezone, language, AND deviceVendor
        const gpcReq = {
            ...normalReq,
            headers: {
                ...normalReq.headers,
                'sec-gpc': '1',
            },
        };
        const gpcDoc = buildAnalyticsRecord(urlId, gpcReq, { ownerId, isBot: false, now: fixedNow });
        assert.equal(gpcDoc.privacyRestricted, true);
        assert.equal(gpcDoc.visitorHash, null);
        assert.equal(gpcDoc.city, null);
        assert.equal(gpcDoc.region, null);
        assert.equal(gpcDoc.timezone, null);
        assert.equal(gpcDoc.language, null);
        assert.equal(gpcDoc.deviceVendor, null);
        assert.equal(gpcDoc.inAppBrowser, 'standalone');
        assert.equal(gpcDoc.continent, 'Asia');
        assert.equal(gpcDoc.country, 'India');
        assert.equal(gpcDoc.entryType, 'bio');
        assert.equal(gpcDoc.ip, undefined);

        // Bot request records coarse botCategory
        const botReq = {
            realUserIP: '198.51.100.99',
            headers: {
                'user-agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
                'cf-ipcountry': 'US',
                'cf-ipcontinent': 'NA',
            },
            query: {},
        };
        const botDoc = buildAnalyticsRecord(urlId, botReq, { ownerId, isBot: true, now: fixedNow });
        assert.equal(botDoc.isBot, true);
        assert.equal(botDoc.botCategory, 'social_preview');
    });
});

// ── 3. Cloudflare Pages Edge Router Header Forwarding ───────────────────────

describe('Cloudflare Pages [[shortId]].js edge geo header forwarding', () => {
    const originalFetch = globalThis.fetch;

    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    it('forwards cf.region, cf.continent, cf.timezone alongside cf.city & cf.country to origin', async () => {
        let forwardedHeaders = null;
        globalThis.fetch = async (upstreamReq) => {
            forwardedHeaders = upstreamReq.headers;
            return new Response(null, {
                status: 302,
                headers: { Location: 'https://example.com' },
            });
        };

        const request = new Request('https://lksnp.qzz.io/promo27', {
            method: 'GET',
            headers: { 'cf-connecting-ip': '203.0.113.10' },
        });
        Object.defineProperty(request, 'cf', {
            value: {
                city: 'Bengaluru',
                country: 'IN',
                region: 'Karnataka',
                continent: 'AS',
                timezone: 'Asia/Kolkata',
            },
        });

        const res = await shortIdEdgeOnRequest({
            request,
            env: {
                API_BASE_URL: 'https://api.example.test',
                BFF_SECRET: 'edge-secret',
            },
            waitUntil: () => {},
        });

        assert.equal(res.status, 302);
        assert.equal(forwardedHeaders.get('cf-ipcity'), 'Bengaluru');
        assert.equal(forwardedHeaders.get('cf-ipcountry'), 'IN');
        assert.equal(forwardedHeaders.get('cf-region'), 'Karnataka');
        assert.equal(forwardedHeaders.get('cf-ipcontinent'), 'AS');
        assert.equal(forwardedHeaders.get('cf-timezone'), 'Asia/Kolkata');
    });
});

// ── 4. Route Shadowing Guard ────────────────────────────────────────────────

describe('analyticsRoutes registration order (zero route shadowing)', () => {
    it('mounts /overview/export and /overview BEFORE /:shortId/export and /:shortId', () => {
        const getPaths = analyticsRoutes.stack
            .filter((layer) => layer.route && layer.route.methods?.get)
            .map((layer) => layer.route.path);

        const idxOverviewExport = getPaths.indexOf('/overview/export');
        const idxOverview = getPaths.indexOf('/overview');
        const idxShortExport = getPaths.indexOf('/:shortId/export');
        const idxShort = getPaths.indexOf('/:shortId');

        assert.ok(idxOverviewExport >= 0, 'expected GET /overview/export');
        assert.ok(idxOverview >= 0, 'expected GET /overview');
        assert.ok(idxShortExport >= 0, 'expected GET /:shortId/export');
        assert.ok(idxShort >= 0, 'expected GET /:shortId');

        assert.ok(idxOverviewExport < idxShort, '/overview/export must precede /:shortId');
        assert.ok(idxOverview < idxShort, '/overview must precede /:shortId');
        assert.ok(idxShortExport < idxShort, '/:shortId/export must precede /:shortId');
    });
});

// ── 5. Controller Pure Helpers & Zero-Math Insights Engine ──────────────────

describe('Analytics controller helpers & Zero-Calculation Insights engine', () => {
    it('enforces tier retention caps (Free 30d, Pro 365d, Business/Admin 730d)', () => {
        const now = new Date('2027-01-02T12:00:00.000Z');
        const free = resolveRetentionPolicy({ user: { role: 'user', subscription: { tier: 'free', status: 'active' } } }, now);
        const pro = resolveRetentionPolicy({ user: { role: 'user', subscription: { tier: 'pro', status: 'active' } } }, now);
        const admin = resolveRetentionPolicy({ user: { role: 'admin' } }, now);

        assert.equal(free.tier, 'free');
        assert.equal(free.retentionDays, 30);
        assert.equal(pro.tier, 'pro');
        assert.equal(pro.retentionDays, 365);
        assert.equal(admin.tier, 'business');
        assert.equal(admin.retentionDays, 730);
    });

    it('computes previous period windows and growth percentages safely', () => {
        const now = new Date('2027-01-10T12:00:00.000Z');
        const retention30d = new Date(now.getTime() - 30 * 86400 * 1000);
        const start7d = new Date(now.getTime() - 7 * 86400 * 1000);

        const prev = computePreviousPeriodWindow({
            normalizedRange: '7d',
            startDate: start7d,
            endDate: null,
            retentionDate: retention30d,
            now,
        });
        assert.equal(prev.endDate.toISOString(), start7d.toISOString());
        assert.equal(prev.startDate.toISOString(), new Date(now.getTime() - 14 * 86400 * 1000).toISOString());

        assert.equal(
            computePreviousPeriodWindow({ normalizedRange: 'all', startDate: retention30d, endDate: null, retentionDate: retention30d, now }),
            null
        );

        assert.equal(computeGrowthPercent(150, 100), 50);
        assert.equal(computeGrowthPercent(75, 100), -25);
        assert.equal(computeGrowthPercent(10, 0), 100);
        assert.equal(computeGrowthPercent(0, 0), 0);
        assert.equal(computeGrowthPercent(10, null), null);
    });

    it('normalizes hours, days, activityMatrix, hour labels, and shares accurately', () => {
        const hours = formatClicksByHour([{ _id: 0, count: 3 }, { _id: 14, count: 27 }], 30);
        assert.equal(hours.length, 24);
        assert.deepEqual(hours[0], { hour: 0, count: 3, share: 10 });
        assert.deepEqual(hours[1], { hour: 1, count: 0, share: 0 });
        assert.deepEqual(hours[14], { hour: 14, count: 27, share: 90 });

        const days = formatClicksByDayOfWeek([{ _id: 1, count: 12 }, { _id: 7, count: 8 }], 20);
        assert.equal(days.length, 7);
        assert.deepEqual(days[0], { day: 0, label: 'Sun', count: 12, share: 60 });
        assert.deepEqual(days[6], { day: 6, label: 'Sat', count: 8, share: 40 });
        assert.deepEqual(days[3], { day: 3, label: 'Wed', count: 0, share: 0 });

        const matrix = formatActivityMatrix([
            { _id: { day: 3, hour: 18 }, count: 25 },
            { _id: { day: 1, hour: 9 }, count: 5 },
        ]);
        assert.equal(matrix.maxCount, 25);
        assert.deepEqual(matrix.cells, [
            { day: 0, hour: 9, count: 5 },
            { day: 2, hour: 18, count: 25 },
        ]);

        assert.equal(formatHourWindow(0), '12:00 AM–1:00 AM');
        assert.equal(formatHourWindow(18), '6:00 PM–7:00 PM');
        assert.deepEqual(attachShares([{ _id: 'India', count: 3 }], 4), [{ _id: 'India', count: 3, share: 75 }]);
    });

    it('buildAnalyticsInsights computes zero-math velocity, engagement, timing, audience, concentration & highlights', () => {
        const insights = buildAnalyticsInsights({
            summary: {
                totalClicks: 100,
                uniqueVisitors: 60,
                humanClicks: 90,
                botClicks: 10,
                privacyRestrictedClicks: 10,
                growthPercent: 30,
            },
            clicksByDate: [
                { _id: '2027-01-01', count: 40, uniqueCount: 25 },
                { _id: '2027-01-02', count: 60, uniqueCount: 35 },
            ],
            clicksByHour: formatClicksByHour([{ _id: 18, count: 40 }, { _id: 10, count: 60 }], 100),
            clicksByDayOfWeek: formatClicksByDayOfWeek([{ _id: 3, count: 80 }, { _id: 1, count: 20 }], 100),
            activityMatrix: formatActivityMatrix([{ _id: { day: 3, hour: 18 }, count: 35 }]),
            clicksByCountry: [{ _id: 'India', count: 70, share: 70 }, { _id: 'United States', count: 30, share: 30 }],
            clicksByContinent: [{ _id: 'Asia', count: 70, share: 70 }, { _id: 'North America', count: 30, share: 30 }],
            countriesReached: 2,
            clicksByDevice: [{ _id: 'Mobile', count: 65, share: 65 }, { _id: 'Desktop', count: 35, share: 35 }],
            clicksByInAppBrowser: [{ _id: 'instagram', count: 30, share: 30 }, { _id: 'standalone', count: 70, share: 70 }],
            clicksByChannel: [{ _id: 'social', count: 55, share: 55 }],
            clicksByLanguage: [{ _id: 'en', count: 80, share: 80 }],
            clicksByBotCategory: [{ _id: 'social_preview', count: 8, share: 80 }],
            topLinks: [
                { shortId: 'top1', customAlias: 'launch', clicks: 80, share: 80 },
                { shortId: 'top2', customAlias: null, clicks: 20, share: 20 },
            ],
            zeroClickLinksCount: 3,
            normalizedRange: '7d',
            retentionDays: 30,
        });

        assert.equal(insights.velocity.trendDirection, 'surging');
        assert.equal(insights.velocity.bestDay.date, '2027-01-02');
        assert.equal(insights.velocity.activeDaysCount, 2);
        assert.equal(insights.velocity.projected30DayClicks, 429);

        // 100 total - 10 GPC = 90 identifiable -> 30 repeat clicks (33.3%), 1.5 clicks/visitor
        assert.equal(insights.engagement.repeatClicks, 30);
        assert.equal(insights.engagement.repeatRate, 33.3);
        assert.equal(insights.engagement.clicksPerVisitor, 1.5);
        assert.equal(insights.engagement.humanRate, 90);
        assert.equal(insights.engagement.botRate, 10);
        assert.equal(insights.engagement.topBotCategory.category, 'social_preview');

        assert.equal(insights.timing.bestWindowLabel, 'Tuesdays · 6:00 PM–7:00 PM');
        assert.equal(insights.timing.weekdayShare, 80);
        assert.equal(insights.timing.weekendShare, 20);
        assert.equal(insights.timing.weekdayVsWeekendRatio, 1.6);

        assert.equal(insights.audience.mobileShare, 65);
        assert.equal(insights.audience.desktopShare, 35);
        assert.equal(insights.audience.inAppShare, 30);
        assert.equal(insights.audience.topInAppBrowser.name, 'instagram');
        assert.equal(insights.audience.countriesReached, 2);
        assert.equal(insights.audience.continentsReached, 2);

        assert.deepEqual(insights.concentration, {
            top1LinkShare: 80,
            top3LinksShare: 100,
            zeroClickLinksCount: 3,
        });
        assert.equal(insights.highlights.length, 6);

        // Zero-click edge case must never produce NaN/Infinity
        const zeroInsights = buildAnalyticsInsights({
            summary: { totalClicks: 0, uniqueVisitors: 0, humanClicks: 0, botClicks: 0, privacyRestrictedClicks: 0, growthPercent: null },
            clicksByHour: formatClicksByHour([]),
            clicksByDayOfWeek: formatClicksByDayOfWeek([]),
            normalizedRange: '30d',
            retentionDays: 30,
        });
        assert.equal(zeroInsights.velocity.projected30DayClicks, 0);
        assert.equal(zeroInsights.timing.bestWindowLabel, null);
        assert.equal(zeroInsights.engagement.clicksPerVisitor, 0);
        assert.equal(zeroInsights.highlights.length, 1);
    });

    it('validates client timezone and falls back to UTC on invalid values', () => {
        assert.equal(resolveValidTimezone({ query: { tz: 'Asia/Kolkata' }, headers: {} }), 'Asia/Kolkata');
        assert.equal(resolveValidTimezone({ query: {}, headers: { 'x-timezone': 'America/New_York' } }), 'America/New_York');
        assert.equal(resolveValidTimezone({ query: { tz: 'Mars/Olympus' }, headers: {} }), 'UTC');
    });
});

// ── 6. Overview & Link Endpoints (Aggregation, Legacy Docs, CSV Safety) ─────

describe('Overview & Enhanced Link Analytics endpoints', () => {
    const origUrlFind = Url.find;
    const origUrlFindOne = Url.findOne;
    const origAnalyticsAggregate = Analytics.aggregate;
    const origAnalyticsFind = Analytics.find;

    afterEach(() => {
        Url.find = origUrlFind;
        Url.findOne = origUrlFindOne;
        Analytics.aggregate = origAnalyticsAggregate;
        Analytics.find = origAnalyticsFind;
    });

    it('GET /api/analytics/overview short-circuits cleanly when user has 0 links', async () => {
        let aggregateCalled = false;
        Url.find = () => ({
            sort() { return this; },
            limit() { return this; },
            select() { return this; },
            async lean() { return []; },
        });
        Analytics.aggregate = async () => {
            aggregateCalled = true;
            return [];
        };

        const res = createMockRes();
        await getOverviewAnalytics(
            {
                user: { _id: new mongoose.Types.ObjectId(), role: 'user', subscription: { tier: 'free', status: 'active' } },
                query: { range: '30d', tz: 'UTC' },
                headers: {},
            },
            res
        );

        assert.equal(res.statusCode, 200);
        assert.equal(aggregateCalled, false, 'should not scan Analytics when user has 0 links');
        assert.equal(res.getHeader('cache-control'), 'private, no-cache, must-revalidate');
        assert.equal(res.getHeader('surrogate-control'), 'no-store');
        assert.equal(res.body.summary.totalClicks, 0);
        assert.equal(res.body.summary.totalLinksCount, 0);
        assert.equal(res.body.clicksByHour.length, 24);
        assert.equal(res.body.clicksByDayOfWeek.length, 7);
        assert.deepEqual(res.body.activityMatrix, { cells: [], maxCount: 0 });
        assert.ok(res.body.insights);
        assert.equal(res.body.meta.privacyMode, 'cookieless-salted-hash');
        assert.equal(res.body.meta.retentionDays, 30);
    });

    it('GET /api/analytics/overview queries both ownerId & legacy docs and computes expanded breakdowns + insights', async () => {
        const userId = new mongoose.Types.ObjectId();
        const link1Id = new mongoose.Types.ObjectId();
        const link2Id = new mongoose.Types.ObjectId();

        let capturedSort = null;
        Url.find = () => ({
            sort(s) { capturedSort = s; return this; },
            limit() { return this; },
            select() { return this; },
            async lean() {
                return [
                    { _id: link2Id, shortId: 'lnk2', customAlias: null, title: null, originalUrl: 'https://docs.test', clicks: 0, isActive: false },
                    { _id: link1Id, shortId: 'lnk1', customAlias: 'brand', title: 'Brand Home', originalUrl: 'https://brand.test', clicks: 80, isActive: true },
                ];
            },
        });

        const capturedPipelines = [];
        Analytics.aggregate = async (pipeline) => {
            capturedPipelines.push(pipeline);
            if (pipeline.some((s) => s.$count)) {
                return [{ count: 50 }];
            }
            return [{
                summaryCounts: [{ totalClicks: 100, hashedClicks: 100, humanClicks: 95, botClicks: 5, privacyRestrictedClicks: 10 }],
                uniqueVisitors: [{ count: 64 }],
                clicksByDate: [{ _id: '2027-01-01', count: 100, uniqueCount: 64 }],
                clicksByHour: [{ _id: 10, count: 40 }],
                clicksByDayOfWeek: [{ _id: 2, count: 60 }],
                activityMatrix: [{ _id: { day: 2, hour: 10 }, count: 40 }],
                topLinks: [{ _id: link1Id, clicks: 80, uniqueVisitors: 50 }],
                clicksByContinent: [{ _id: 'Asia', count: 70 }],
                clicksByCountry: [{ _id: 'India', count: 70 }],
                countriesReached: [{ count: 3 }],
                clicksByRegion: [{ _id: { region: 'Maharashtra', country: 'India' }, count: 35 }],
                clicksByCity: [{ _id: { city: 'Mumbai', country: 'India' }, count: 35 }],
                clicksByTimezone: [{ _id: 'Asia/Kolkata', count: 70 }],
                clicksByDevice: [{ _id: 'Mobile', count: 65 }],
                clicksByDeviceVendor: [{ _id: 'Apple', count: 40 }],
                clicksByOS: [{ _id: 'iOS', count: 40 }],
                clicksByBrowser: [{ _id: 'Safari', count: 40 }],
                clicksByInAppBrowser: [{ _id: 'instagram', count: 30 }, { _id: 'standalone', count: 70 }],
                clicksByProtocol: [{ _id: 'HTTP/3', count: 75 }, { _id: 'HTTP/2', count: 25 }],
                clicksByBotCategory: [{ _id: 'social_preview', count: 4 }, { _id: 'search_crawler', count: 1 }],
                clicksByReferrer: [{ _id: 't.co', count: 30 }],
                clicksByChannel: [{ _id: 'social', count: 30 }],
                clicksByEntryType: [{ _id: 'redirect', count: 80 }, { _id: 'qr', count: 20 }],
                clicksByDeviceMatch: [{ _id: 'ios', count: 40 }],
                clicksByTimeMatch: [{ _id: 'Business Hours', count: 25 }],
                clicksByUtmSource: [{ _id: 'twitter', count: 25 }],
                clicksByUtmMedium: [{ _id: 'social', count: 25 }],
                clicksByUtmCampaign: [{ _id: 'launch', count: 25 }],
                clicksByUtmTerm: [{ _id: 'shortener', count: 10 }],
                clicksByUtmContent: [{ _id: 'hero', count: 15 }],
                utmMatrix: [{ _id: { source: 'twitter', medium: 'social', campaign: 'launch' }, clicks: 25, uniqueVisitors: 18 }],
                clicksByLanguage: [{ _id: 'en', count: 60 }],
            }];
        };

        const res = createMockRes();
        await getOverviewAnalytics(
            {
                user: { _id: userId, role: 'user', subscription: { tier: 'free', status: 'active' } },
                query: { range: '7d', tz: 'Asia/Kolkata' },
                headers: {},
            },
            res
        );

        assert.equal(res.statusCode, 200);
        // Verify Cosmos DB-safe single-field sort on createdAt and bounded urlId $in match
        assert.deepEqual(capturedSort, { createdAt: -1 });
        assert.equal(res.body.linksList[0].shortId, 'lnk1', 'linksList must still be sorted by clicks desc in memory');
        const matchStage = capturedPipelines[0][0].$match;
        assert.deepEqual(matchStage.urlId, { $in: [link2Id, link1Id] });
        assert.deepEqual(res.body.clicksByProtocol[0], { _id: 'HTTP/3', count: 75, share: 75 });

        // Summary & pre-computed shares verification
        assert.equal(res.body.summary.totalClicks, 100);
        assert.equal(res.body.summary.growthPercent, 100);
        assert.equal(res.body.topLinks[0].share, 80);
        assert.deepEqual(res.body.clicksByContinent[0], { _id: 'Asia', count: 70, share: 70 });
        assert.deepEqual(res.body.clicksByRegion[0], { _id: 'Maharashtra', region: 'Maharashtra', country: 'India', count: 35, share: 35 });
        assert.deepEqual(res.body.clicksByCity[0], { _id: 'Mumbai', city: 'Mumbai', country: 'India', count: 35, share: 35 });
        assert.deepEqual(res.body.clicksByDeviceVendor[0], { _id: 'Apple', count: 40, share: 40 });
        assert.deepEqual(res.body.clicksByInAppBrowser[0], { _id: 'instagram', count: 30, share: 30 });
        assert.deepEqual(res.body.clicksByBotCategory[0], { _id: 'social_preview', count: 4, share: 80 });
        assert.deepEqual(res.body.clicksByEntryType[1], { _id: 'qr', count: 20, share: 20 });
        assert.deepEqual(res.body.clicksByTimeMatch[0], { _id: 'Business Hours', count: 25, share: 25 });
        assert.deepEqual(res.body.utmMatrix[0], {
            source: 'twitter',
            medium: 'social',
            campaign: 'launch',
            clicks: 25,
            uniqueVisitors: 18,
            share: 25,
        });
        assert.deepEqual(res.body.activityMatrix, { cells: [{ day: 1, hour: 10, count: 40 }], maxCount: 40 });
        assert.equal(res.body.insights.concentration.zeroClickLinksCount, 1);
        assert.equal(res.body.insights.timing.bestWindowLabel, 'Mondays · 10:00 AM–11:00 AM');
        assert.equal(res.body.insights.audience.countriesReached, 3);
        assert.ok(res.body.insights.highlights.length >= 4);
    });

    it('GET /api/analytics/overview flags retentionClamped=true when Free user requests 90d', async () => {
        const userId = new mongoose.Types.ObjectId();
        Url.find = () => ({
            sort() { return this; },
            limit() { return this; },
            select() { return this; },
            async lean() { return []; },
        });

        const res = createMockRes();
        await getOverviewAnalytics(
            {
                user: { _id: userId, role: 'user', subscription: { tier: 'free', status: 'active' } },
                query: { range: '90d', tz: 'UTC' },
                headers: {},
            },
            res
        );

        assert.equal(res.statusCode, 200);
        assert.equal(res.body.meta.retentionDays, 30);
        assert.equal(res.body.meta.retentionClamped, true);
    });

    it('GET /api/analytics/overview/export generates CWE-1236 formula-safe CSV with zero PII', async () => {
        const userId = new mongoose.Types.ObjectId();
        const link1Id = new mongoose.Types.ObjectId();

        Url.find = () => ({
            sort() { return this; },
            limit() { return this; },
            select() { return this; },
            async lean() {
                return [{ _id: link1Id, shortId: 'lnk1', customAlias: 'safe', title: '=CMD|"calc"!A0' }];
            },
        });

        Analytics.find = () => ({
            sort() { return this; },
            limit() { return this; },
            select() { return this; },
            async lean() {
                return [{
                    urlId: link1Id,
                    timestamp: new Date('2027-01-02T10:00:00.000Z'),
                    continent: 'Asia',
                    country: 'India',
                    region: 'Karnataka',
                    city: 'Bengaluru',
                    timezone: 'Asia/Kolkata',
                    device: 'Desktop',
                    deviceVendor: 'Apple',
                    browser: 'Chrome',
                    inAppBrowser: 'standalone',
                    os: 'macOS',
                    language: 'en',
                    channel: 'social',
                    entryType: 'qr',
                    referrer: 'x.com',
                    utmSource: '+malicious',
                    utmMedium: 'social',
                    utmCampaign: '@SUM(A1:A5)',
                    utmTerm: 'short',
                    utmContent: 'cta',
                    deviceMatchType: null,
                    timeMatchType: 'Morning',
                    isBot: false,
                    botCategory: null,
                    privacyRestricted: false,
                }];
            },
        });

        const res = createMockRes();
        await exportOverviewAnalyticsCsv(
            {
                user: { _id: userId, role: 'user', subscription: { tier: 'pro', status: 'active' } },
                query: { range: '7d' },
                headers: {},
            },
            res
        );

        assert.equal(res.statusCode, 200);
        assert.equal(res.getHeader('content-type'), 'text/csv; charset=utf-8');
        assert.equal(res.getHeader('cache-control'), 'private, no-store');
        assert.equal(res.getHeader('surrogate-control'), 'no-store');
        assert.match(res.body, /^Timestamp,Short ID,Custom Alias,Title,Continent,/);
        assert.ok(!res.body.includes(',IP,'), 'CSV must not contain IP columns');
        assert.ok(res.body.includes(`"'=CMD|""calc""!A0"`), 'formula prefix in title must be neutralized');
        assert.ok(res.body.includes(`"'+malicious"`), 'formula prefix in utmSource must be neutralized');
        assert.ok(res.body.includes(`"'@SUM(A1:A5)"`), 'formula prefix in utmCampaign must be neutralized');
    });

    it('GET /api/analytics/:shortId returns backward-compatible payload plus expanded metrics, insights & anonymized recentClicks', async () => {
        const userId = new mongoose.Types.ObjectId();
        const urlId = new mongoose.Types.ObjectId();

        Url.findOne = () => ({
            populate() { return this; },
            async lean() {
                return {
                    _id: urlId,
                    shortId: 'demo123',
                    originalUrl: 'https://example.com',
                    createdBy: userId,
                    clicks: 12,
                };
            },
        });

        Analytics.aggregate = async (pipeline) => {
            if (pipeline.some((s) => s.$count)) {
                return [{ count: 8 }];
            }
            return [{
                summaryCounts: [{ totalClicks: 12, humanClicks: 11, botClicks: 1, privacyRestrictedClicks: 2 }],
                uniqueVisitors: [{ count: 9 }],
                clicksByDate: [{ _id: '2027-01-02', count: 12, uniqueCount: 9 }],
                clicksByHour: [{ _id: 9, count: 12 }],
                clicksByDayOfWeek: [{ _id: 7, count: 12 }],
                activityMatrix: [{ _id: { day: 7, hour: 9 }, count: 12 }],
                clicksByContinent: [{ _id: 'North America', count: 10 }],
                clicksByCountry: [{ _id: 'United States', count: 10 }],
                countriesReached: [{ count: 1 }],
                clicksByRegion: [{ _id: { region: 'Texas', country: 'United States' }, count: 6 }],
                clicksByCity: [{ _id: { city: 'Austin', country: 'United States' }, count: 6 }],
                clicksByTimezone: [{ _id: 'America/Chicago', count: 6 }],
                clicksByDevice: [{ _id: 'Desktop', count: 12 }],
                clicksByDeviceVendor: [{ _id: 'Apple', count: 8 }],
                clicksByOS: [{ _id: 'macOS', count: 8 }],
                clicksByBrowser: [{ _id: 'Chrome', count: 10 }],
                clicksByInAppBrowser: [{ _id: 'standalone', count: 12 }],
                clicksByBotCategory: [{ _id: 'monitoring', count: 1 }],
                clicksByDeviceMatch: [{ _id: 'desktop', count: 12 }],
                clicksByTimeMatch: [{ _id: 'Weekend', count: 12 }],
                clicksByReferrer: [{ _id: 'github.com', count: 7 }],
                clicksByChannel: [{ _id: 'referral', count: 7 }],
                clicksByEntryType: [{ _id: 'redirect', count: 12 }],
                clicksByUtmSource: [{ _id: 'readme', count: 5 }],
                clicksByUtmMedium: [{ _id: 'docs', count: 5 }],
                clicksByUtmCampaign: [{ _id: 'v2', count: 5 }],
                clicksByUtmTerm: [],
                clicksByUtmContent: [],
                utmMatrix: [{ _id: { source: 'readme', medium: 'docs', campaign: 'v2' }, clicks: 5, uniqueVisitors: 4 }],
                clicksByLanguage: [{ _id: 'en', count: 10 }],
                recentClicks: [{
                    timestamp: '2027-01-02T09:15:00.000Z',
                    continent: 'North America',
                    country: 'United States',
                    region: 'Texas',
                    city: 'Austin',
                    device: 'Desktop',
                    deviceVendor: 'Apple',
                    os: 'macOS',
                    browser: 'Chrome',
                    inAppBrowser: 'standalone',
                    language: 'en',
                    channel: 'referral',
                    referrer: 'github.com',
                    entryType: 'redirect',
                    deviceMatchType: 'desktop',
                    timeMatchType: 'Weekend',
                    isBot: false,
                    botCategory: null,
                    privacyRestricted: false,
                }],
            }];
        };

        const res = createMockRes();
        await getUrlAnalytics(
            {
                params: { shortId: 'demo123' },
                query: { range: '7d', tz: 'UTC' },
                headers: {},
                user: { _id: userId, role: 'user', subscription: { tier: 'pro', status: 'active' } },
            },
            res
        );

        assert.equal(res.statusCode, 200);
        assert.equal(res.body.url.shortId, 'demo123');
        assert.equal(res.body.analytics.summary.totalClicks, 12);
        assert.equal(res.body.analytics.summary.uniqueVisitors, 9);
        assert.equal(res.body.analytics.summary.growthPercent, 50);
        assert.deepEqual(res.body.analytics.clicksByLocation, res.body.analytics.clicksByCountry);
        assert.equal(res.body.analytics.clicksByCountry[0].share, 83.3);
        assert.equal(res.body.analytics.clicksByBotCategory[0].share, 100);
        assert.equal(res.body.analytics.insights.concentration, null);
        assert.equal(res.body.analytics.insights.timing.bestWindowLabel, 'Saturdays · 9:00 AM–10:00 AM');
        assert.equal(res.body.analytics.recentClicks.length, 1);
        assert.equal(res.body.analytics.recentClicks[0].ip, undefined);
        assert.equal(res.body.analytics.recentClicks[0].visitorHash, undefined);
        assert.equal(res.body.analytics.recentClicks[0].userAgent, undefined);
        assert.equal(res.body.meta.privacyMode, 'cookieless-salted-hash');
    });

    it('GET /api/analytics/:shortId/export produces CWE-1236 safe CSV without PII', async () => {
        const userId = new mongoose.Types.ObjectId();
        const urlId = new mongoose.Types.ObjectId();

        Url.findOne = () => ({
            populate() { return this; },
            async lean() {
                return { _id: urlId, shortId: 'demo123', createdBy: userId };
            },
        });
        Analytics.find = () => ({
            sort() { return this; },
            limit() { return this; },
            select() { return this; },
            async lean() {
                return [{
                    timestamp: new Date('2027-01-02T09:15:00.000Z'),
                    continent: 'Asia',
                    country: 'India',
                    region: 'Delhi',
                    city: 'New Delhi',
                    timezone: 'Asia/Kolkata',
                    device: 'Mobile',
                    deviceVendor: null,
                    browser: 'Chrome',
                    inAppBrowser: 'standalone',
                    os: 'Android',
                    language: 'hi',
                    channel: 'direct',
                    entryType: 'redirect',
                    referrer: 'direct',
                    utmSource: '=1+1',
                    utmMedium: null,
                    utmCampaign: null,
                    utmTerm: null,
                    utmContent: null,
                    deviceMatchType: null,
                    timeMatchType: null,
                    isBot: false,
                    botCategory: null,
                    privacyRestricted: true,
                }];
            },
        });

        const res = createMockRes();
        await exportUrlAnalyticsCsv(
            {
                params: { shortId: 'demo123' },
                query: { range: '24h' },
                headers: {},
                user: { _id: userId, role: 'user', subscription: { tier: 'free', status: 'active' } },
            },
            res
        );

        assert.equal(res.statusCode, 200);
        assert.equal(res.getHeader('cache-control'), 'private, no-store');
        assert.ok(res.body.includes(`"'=1+1"`));
        assert.ok(res.body.includes('"true"'));
    });

    it('canonicalizes legacy IANA timezone aliases like Asia/Calcutta and falls back to UTC on MongoDB Location40485', async () => {
        assert.equal(resolveValidTimezone({ query: { tz: 'Asia/Calcutta' } }), 'Asia/Kolkata');
        assert.equal(resolveValidTimezone({ query: { tz: 'Europe/Kiev' } }), 'Europe/Kyiv');
        assert.equal(resolveValidTimezone({ query: { tz: 'US/Eastern' } }), 'America/New_York');

        const userId = new mongoose.Types.ObjectId();
        const urlId = new mongoose.Types.ObjectId();

        Url.find = () => ({
            sort() { return this; },
            limit() { return this; },
            select() { return this; },
            async lean() {
                return [{ _id: urlId, shortId: 'tz1', originalUrl: 'https://example.com', clicks: 2, isActive: true }];
            },
        });

        let aggCalls = 0;
        Analytics.aggregate = async (pipeline) => {
            aggCalls += 1;
            const facet = pipeline.find((s) => s.$facet)?.$facet;
            if (facet) {
                const tzUsed = facet.clicksByHour?.[0]?.$group?._id?.$hour?.timezone;
                if (tzUsed !== 'UTC') {
                    const tzErr = new Error(`unrecognized time zone identifier: "${tzUsed}"`);
                    tzErr.code = 40485;
                    throw tzErr;
                }
                return [{
                    summaryCounts: [{ totalClicks: 2, humanClicks: 2, botClicks: 0, privacyRestrictedClicks: 0 }],
                    uniqueVisitors: [{ count: 1 }],
                    clicksByDate: [],
                    clicksByHour: [],
                    clicksByDayOfWeek: [],
                    activityMatrix: [],
                    topLinks: [],
                }];
            }
            return [{ count: 0 }];
        };

        const res = createMockRes();
        await getOverviewAnalytics(
            {
                query: { tz: 'Asia/Calcutta', range: '30d' },
                headers: {},
                user: { _id: String(userId), role: 'user', subscription: { tier: 'pro', status: 'active' } },
            },
            res
        );

        assert.equal(res.statusCode, 200);
        assert.equal(res.body.meta.tz, 'UTC');
        assert.equal(res.body.summary.totalClicks, 2);
        assert.ok(aggCalls >= 2, 'expected retry with UTC after Location40485');
    });

    it('handles Cosmos DB null/object region rows without [object Object], infers continents & handles legacy unhashed clicks cleanly', async () => {
        const userId = new mongoose.Types.ObjectId();
        const urlId = new mongoose.Types.ObjectId();

        Url.find = () => ({
            sort() { return this; },
            limit() { return this; },
            select() { return this; },
            async lean() {
                return [{ _id: urlId, shortId: 'leg1', originalUrl: 'https://example.com', clicks: 5, isActive: true }];
            },
        });

        Analytics.aggregate = async (pipeline) => {
            if (pipeline.some((s) => s.$count)) {
                return [{ count: 0 }];
            }
            // Verify Cosmos DB-safe $exists + $type string guard on optional region facet
            const facet = pipeline.find((s) => s.$facet)?.$facet;
            assert.equal(facet.clicksByRegion[0].$match.region.$exists, true);
            assert.equal(facet.clicksByRegion[0].$match.region.$type, 'string');

            return [{
                summaryCounts: [{ totalClicks: 5, hashedClicks: 0, humanClicks: 5, botClicks: 0, privacyRestrictedClicks: 0 }],
                uniqueVisitors: [],
                clicksByDate: [{ _id: '2026-12-29', count: 5, uniqueCount: 0 }],
                clicksByHour: [{ _id: 21, count: 5 }],
                clicksByDayOfWeek: [{ _id: 3, count: 5 }],
                activityMatrix: [{ _id: { day: 3, hour: 21 }, count: 5 }],
                topLinks: [{ _id: urlId, clicks: 5, uniqueVisitors: 0 }],
                clicksByContinent: [],
                clicksByCountry: [{ _id: 'India', count: 5 }],
                countriesReached: [{ count: 1 }],
                // Simulate Cosmos DB returning null region object
                clicksByRegion: [{ _id: { region: null, country: 'India' }, count: 5 }],
                clicksByCity: [{ _id: { city: 'Kolkata', country: 'India' }, count: 5 }],
            }];
        };

        const res = createMockRes();
        await getOverviewAnalytics(
            {
                query: { tz: 'Asia/Kolkata', range: 'all' },
                headers: {},
                user: { _id: userId, role: 'user', subscription: { tier: 'pro', status: 'active' } },
            },
            res
        );

        assert.equal(res.statusCode, 200);
        // Null region object must be filtered out completely (zero [object Object])
        assert.deepEqual(res.body.clicksByRegion, []);
        // Continent auto-inferred from India -> Asia
        assert.deepEqual(res.body.clicksByContinent, [{ _id: 'Asia', count: 5, share: 100 }]);
        // Legacy unhashed clicks do NOT produce bogus 100% repeat rate
        assert.equal(res.body.insights.engagement.hasVisitorHashData, false);
        assert.equal(res.body.insights.engagement.repeatRate, 0);
        assert.ok(res.body.insights.engagement.qualityScore >= 80);
        // Time-of-day buckets populated
        assert.equal(res.body.insights.timing.peakTimeOfDay.id, 'evening');
        assert.equal(res.body.insights.timing.peakTimeOfDay.share, 100);
    });

    it('enriches privacy-safe signals: continent fallback, HTTP protocol, Client Hints OS & Apple vendor inference', () => {
        assert.equal(inferContinentFromCountry('India'), 'Asia');
        assert.equal(inferContinentFromCountry('United States'), 'North America');
        assert.equal(inferContinentFromCountry('Unknown'), null);

        assert.equal(normalizeHttpProtocol('HTTP/3'), 'HTTP/3');
        assert.equal(normalizeHttpProtocol('h2'), 'HTTP/2');
        assert.equal(normalizeHttpProtocol('HTTP/1.1'), 'HTTP/1.1');
        assert.equal(normalizeHttpProtocol('invalid'), null);

        assert.equal(parseClientHintPlatform('"macOS"'), 'macOS');
        assert.equal(parseClientHintPlatform('"Windows"'), 'Windows');

        const urlId = new mongoose.Types.ObjectId();
        const doc = buildAnalyticsRecord(
            urlId,
            {
                headers: {
                    'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
                    'cf-ipcountry': 'IN',
                    'cf-http-protocol': 'HTTP/3',
                    'sec-ch-ua-platform': '"macOS"',
                },
                query: {},
                realUserIP: '203.0.113.5',
            },
            { isBot: false }
        );
        assert.equal(doc.continent, 'Asia');
        assert.equal(doc.os, 'macOS');
        assert.equal(doc.deviceVendor, 'Apple');
        assert.equal(doc.httpProtocol, 'HTTP/3');

        // Sec-GPC still omits deviceVendor
        const gpcDoc = buildAnalyticsRecord(
            urlId,
            {
                headers: {
                    'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
                    'cf-ipcountry': 'IN',
                    'cf-http-protocol': 'HTTP/3',
                    'sec-gpc': '1',
                },
                query: {},
                realUserIP: '203.0.113.5',
            },
            { isBot: false }
        );
        assert.equal(gpcDoc.deviceVendor, null);
        assert.equal(gpcDoc.httpProtocol, 'HTTP/3');
    });

    it('client/functions/api/[[path]].js forwards cf.region, cf.continent, cf.timezone & cf.httpProtocol', async () => {
        let forwardedHeaders = null;
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async (req) => {
            forwardedHeaders = req.headers;
            return new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
            });
        };

        try {
            const req = new Request('https://beta.lksnp.qzz.io/api/url/abc/verify', {
                method: 'POST',
                headers: { 'cf-connecting-ip': '203.0.113.9' },
            });
            Object.defineProperty(req, 'cf', {
                value: {
                    country: 'IN',
                    city: 'Kolkata',
                    region: 'West Bengal',
                    continent: 'AS',
                    timezone: 'Asia/Kolkata',
                    httpProtocol: 'HTTP/3',
                },
            });

            const res = await apiBffOnRequest({
                request: req,
                env: {
                    API_BASE_URL: 'https://api-beta.lksnp.qzz.io',
                    CF_CLIENT_ID: 'id',
                    CF_CLIENT_SECRET: 'secret',
                },
                waitUntil: () => {},
            });

            assert.equal(res.status, 200);
            assert.equal(forwardedHeaders.get('cf-ipcountry'), 'IN');
            assert.equal(forwardedHeaders.get('cf-ipcity'), 'Kolkata');
            assert.equal(forwardedHeaders.get('cf-region'), 'West Bengal');
            assert.equal(forwardedHeaders.get('cf-ipcontinent'), 'AS');
            assert.equal(forwardedHeaders.get('cf-timezone'), 'Asia/Kolkata');
            assert.equal(forwardedHeaders.get('cf-http-protocol'), 'HTTP/3');
        } finally {
            globalThis.fetch = originalFetch;
        }
    });
});
