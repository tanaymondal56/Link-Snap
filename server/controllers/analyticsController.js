import mongoose from 'mongoose';
import Analytics, { ANALYTICS_MAX_TTL_DAYS } from '../models/Analytics.js';
import Url from '../models/Url.js';
import logger from '../utils/logger.js';
import { TIERS, getEffectiveTier } from '../services/subscriptionService.js';
import { redisGet, redisSet, redisIncr } from '../config/redis.js';
import { applyJitter, coalesceInflight } from '../services/cacheService.js';
import { inferContinentFromCountry } from '../services/analyticsService.js';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);
const inflightAnalytics = new Map();
const inflightOverview = new Map();

// Cache analytics for 3 minutes — short enough to feel near-real-time,
// long enough to eliminate redundant aggregations on rapid dashboard refreshes.
const ANALYTICS_TTL = 180;
const CSV_EXPORT_MAX_ROWS = 10000;
const MAX_OVERVIEW_URLS = 2000; // Bounded $in safety limit (matches Pro tier link cap)
const MAX_LINKS_LIST = 200; // Compact UI link switcher cap
const PRIVACY_MODE = 'cookieless-salted-hash';
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FULL_DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const RANGE_DURATIONS_MS = {
    '24h': 24 * 60 * 60 * 1000,
    '7d': 7 * 24 * 60 * 60 * 1000,
    '30d': 30 * 24 * 60 * 60 * 1000,
    '90d': 90 * 24 * 60 * 60 * 1000,
};

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const calcShare = (count, total) => (total > 0 ? round1(((Number(count) || 0) / total) * 100) : 0);

/**
 * Format an hour integer (0..23) into a readable 1-hour window label (e.g. "6:00 PM–7:00 PM").
 *
 * @param {number} hour
 * @returns {string}
 */
export const formatHourWindow = (hour) => {
    const fmt = (h) => {
        const normalized = ((h % 24) + 24) % 24;
        const suffix = normalized >= 12 ? 'PM' : 'AM';
        const h12 = normalized % 12 === 0 ? 12 : normalized % 12;
        return `${h12}:00 ${suffix}`;
    };
    return `${fmt(hour)}–${fmt(hour + 1)}`;
};

/**
 * Attach pre-computed `share` (%) to standard `{ _id, count }` breakdown items.
 *
 * @param {Array<{ _id: unknown, count: number }>} rows
 * @param {number} denominator
 * @returns {Array<{ _id: unknown, count: number, share: number }>}
 */
export const attachShares = (rows = [], denominator = 0) => {
    if (!Array.isArray(rows)) return [];
    return rows.map((r) => {
        const count = Number(r?.count) || 0;
        return {
            ...r,
            count,
            share: calcShare(count, denominator),
        };
    });
};

/**
 * Neutralize CWE-1236 spreadsheet formula prefixes and properly quote CSV cell values.
 *
 * @param {unknown} val
 * @returns {string}
 */
export const safeCsvCell = (val) => {
    const raw = val == null ? '' : String(val);
    const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return `"${neutralized.replace(/"/g, '""')}"`;
};

/**
 * Parse and bound analytics date range filters while strictly enforcing tier retention limits.
 *
 * @param {{ range?: string, from?: string, to?: string, retentionDate?: Date|null, now?: Date }} params
 * @returns {{ normalizedRange: string, startDate: Date|null, endDate: Date|null, fromKey: string, toKey: string, retentionClamped: boolean }}
 */
export const parseAnalyticsDateRange = ({ range, from, to, retentionDate = null, now = new Date() } = {}) => {
    const rawRange = typeof range === 'string' ? range.trim().toLowerCase() : 'all';
    const normalizedRange = Object.hasOwn(RANGE_DURATIONS_MS, rawRange) || rawRange === 'all' ? rawRange : 'all';

    let startDate = retentionDate ? new Date(retentionDate.getTime()) : null;
    let endDate = null;
    let retentionClamped = false;

    if (normalizedRange !== 'all') {
        const rangeStart = new Date(now.getTime() - RANGE_DURATIONS_MS[normalizedRange]);
        if (startDate && rangeStart.getTime() < startDate.getTime()) {
            retentionClamped = true;
        } else {
            startDate = rangeStart;
        }
    }

    let fromKey = 'none';
    if (typeof from === 'string' && from.trim()) {
        const parsedFrom = new Date(from.trim());
        if (!Number.isNaN(parsedFrom.getTime())) {
            if (startDate && parsedFrom.getTime() < startDate.getTime()) {
                if (retentionDate && parsedFrom.getTime() < retentionDate.getTime()) {
                    retentionClamped = true;
                }
            } else {
                startDate = parsedFrom;
            }
            fromKey = parsedFrom.toISOString();
        }
    }

    let toKey = 'none';
    if (typeof to === 'string' && to.trim()) {
        const parsedTo = new Date(to.trim());
        if (!Number.isNaN(parsedTo.getTime())) {
            // Never allow endDate earlier than startDate
            if (!startDate || parsedTo.getTime() >= startDate.getTime()) {
                endDate = parsedTo;
                toKey = parsedTo.toISOString();
            }
        }
    }

    return { normalizedRange, startDate, endDate, fromKey, toKey, retentionClamped };
};

// Canonicalize deprecated IANA timezone aliases that browsers (e.g. Chrome on Windows/Android)
// emit but strict MongoDB tzdata builds reject with Location40485 ("unrecognized time zone identifier").
const LEGACY_TIMEZONE_ALIASES = {
    'Asia/Calcutta': 'Asia/Kolkata',
    'Asia/Katmandu': 'Asia/Kathmandu',
    'Asia/Saigon': 'Asia/Ho_Chi_Minh',
    'Asia/Rangoon': 'Asia/Yangon',
    'Asia/Chungking': 'Asia/Shanghai',
    'Asia/Chongqing': 'Asia/Shanghai',
    'Asia/Harbin': 'Asia/Shanghai',
    'Asia/Kashgar': 'Asia/Urumqi',
    'Asia/Ujung_Pandang': 'Asia/Makassar',
    'Asia/Macao': 'Asia/Macau',
    'Asia/Dacca': 'Asia/Dhaka',
    'Asia/Thimbu': 'Asia/Thimphu',
    'Europe/Kiev': 'Europe/Kyiv',
    'US/Eastern': 'America/New_York',
    'US/Central': 'America/Chicago',
    'US/Mountain': 'America/Denver',
    'US/Pacific': 'America/Los_Angeles',
    'US/Alaska': 'America/Anchorage',
    'US/Hawaii': 'Pacific/Honolulu',
    'Canada/Eastern': 'America/Toronto',
    'Canada/Central': 'America/Winnipeg',
    'Canada/Mountain': 'America/Edmonton',
    'Canada/Pacific': 'America/Vancouver',
    'Australia/ACT': 'Australia/Sydney',
    'Australia/NSW': 'Australia/Sydney',
    'Australia/Victoria': 'Australia/Melbourne',
    'Etc/GMT': 'UTC',
    'Etc/UTC': 'UTC',
    'GMT': 'UTC',
};

const isMongoTimezoneError = (err) => {
    if (!err) return false;
    if (err.code === 40485 || err.codeName === 'Location40485') return true;
    const msg = String(err.message || '');
    return /unrecognized time\s*zone|invalid time\s*zone|time\s*zone/i.test(msg);
};

/**
 * Validate and normalize client timezone header/query parameter.
 *
 * @param {object} req
 * @returns {string}
 */
export const resolveValidTimezone = (req) => {
    const requestedTz = req?.query?.tz || req?.headers?.['x-timezone'] || 'UTC';
    if (!requestedTz || typeof requestedTz !== 'string') return 'UTC';
    const trimmed = requestedTz.trim().slice(0, 64);
    if (!trimmed) return 'UTC';
    const canonical = LEGACY_TIMEZONE_ALIASES[trimmed] || trimmed;
    try {
        Intl.DateTimeFormat(undefined, { timeZone: canonical });
        return canonical;
    } catch {
        return 'UTC';
    }
};

/**
 * Execute an analytics aggregation pipeline with automatic fallback to 'UTC' if MongoDB's
 * tzdata rejects a rare/legacy timezone identifier (Location40485), preventing HTTP 500s.
 */
const runAnalyticsFacetWithTzFallback = async (buildPipeline, requestedTz) => {
    try {
        const rows = await Analytics.aggregate(buildPipeline(requestedTz));
        return { aggResult: rows?.[0] || {}, effectiveTz: requestedTz };
    } catch (err) {
        if (requestedTz !== 'UTC' && isMongoTimezoneError(err)) {
            logger.warn(`[Analytics] MongoDB rejected timezone "${requestedTz}", falling back to UTC: ${err.message}`);
            const rows = await Analytics.aggregate(buildPipeline('UTC'));
            return { aggResult: rows?.[0] || {}, effectiveTz: 'UTC' };
        }
        throw err;
    }
};

/**
 * Resolve tier retention policy (strictly bounded by privacy storage limitation <= 730 days).
 *
 * @param {object} req
 * @param {Date} [now]
 * @returns {{ tier: string, retentionDays: number, retentionDate: Date }}
 */
export const resolveRetentionPolicy = (req, now = new Date()) => {
    const isAdmin = req?.user?.role === 'admin' || req?.user?.role === 'master_admin';
    const tier = isAdmin ? 'business' : getEffectiveTier(req?.user);
    const rawRetention = TIERS[tier]?.analyticsRetention ?? TIERS.free.analyticsRetention;
    const retentionDays = rawRetention === Infinity
        ? ANALYTICS_MAX_TTL_DAYS
        : Math.min(Number(rawRetention) || TIERS.free.analyticsRetention, ANALYTICS_MAX_TTL_DAYS);

    const retentionDate = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
    return { tier, retentionDays, retentionDate };
};

/**
 * Compute the preceding comparison period window for growth % metrics.
 * Returns null when range === 'all' without explicit custom bounds or when previous window falls
 * completely outside the user's tier retention limit.
 *
 * @param {{ normalizedRange: string, startDate: Date|null, endDate: Date|null, retentionDate: Date|null, fromKey: string, now?: Date }} params
 * @returns {{ startDate: Date, endDate: Date }|null}
 */
export const computePreviousPeriodWindow = ({
    normalizedRange,
    startDate,
    endDate,
    retentionDate,
    fromKey = 'none',
    now = new Date(),
} = {}) => {
    if (!startDate) return null;
    if (normalizedRange === 'all' && fromKey === 'none') return null;

    const effectiveEnd = endDate || now;
    const durationMs = Math.max(60 * 1000, effectiveEnd.getTime() - startDate.getTime());
    const prevEnd = new Date(startDate.getTime());
    let prevStart = new Date(startDate.getTime() - durationMs);

    if (retentionDate) {
        if (prevEnd.getTime() <= retentionDate.getTime()) {
            return null;
        }
        if (prevStart.getTime() < retentionDate.getTime()) {
            prevStart = new Date(retentionDate.getTime());
        }
    }

    if (prevStart.getTime() >= prevEnd.getTime()) return null;
    return { startDate: prevStart, endDate: prevEnd };
};

/**
 * Calculate period-over-period growth percentage (rounded to 1 decimal place).
 *
 * @param {number} currentClicks
 * @param {number|null} previousClicks
 * @returns {number|null}
 */
export const computeGrowthPercent = (currentClicks, previousClicks) => {
    if (previousClicks === null || previousClicks === undefined) return null;
    if (previousClicks === 0) {
        return currentClicks > 0 ? 100 : 0;
    }
    return Math.round(((currentClicks - previousClicks) / previousClicks) * 1000) / 10;
};

/**
 * Normalize sparse hour aggregation rows into a dense 24-hour array (0..23) with pre-computed share.
 *
 * @param {Array<{ _id: number, count: number }>} rows
 * @param {number} [totalClicks]
 * @returns {Array<{ hour: number, count: number, share: number }>}
 */
export const formatClicksByHour = (rows = [], totalClicks = 0) => {
    const map = new Map();
    let inferredTotal = 0;
    if (Array.isArray(rows)) {
        for (const r of rows) {
            const h = Number(r?._id);
            const c = Number(r?.count) || 0;
            if (Number.isInteger(h) && h >= 0 && h <= 23) {
                map.set(h, c);
                inferredTotal += c;
            }
        }
    }
    const denom = totalClicks > 0 ? totalClicks : inferredTotal;
    return Array.from({ length: 24 }, (_, hour) => {
        const count = map.get(hour) || 0;
        return {
            hour,
            count,
            share: calcShare(count, denom),
        };
    });
};

/**
 * Normalize sparse MongoDB $dayOfWeek (1=Sun..7=Sat) rows into a dense 7-day array (0=Sun..6=Sat) with share.
 *
 * @param {Array<{ _id: number, count: number }>} rows
 * @param {number} [totalClicks]
 * @returns {Array<{ day: number, label: string, count: number, share: number }>}
 */
export const formatClicksByDayOfWeek = (rows = [], totalClicks = 0) => {
    const map = new Map();
    let inferredTotal = 0;
    if (Array.isArray(rows)) {
        for (const r of rows) {
            const mongoDay = Number(r?._id); // 1=Sun .. 7=Sat
            const day = mongoDay - 1;
            const c = Number(r?.count) || 0;
            if (Number.isInteger(day) && day >= 0 && day <= 6) {
                map.set(day, c);
                inferredTotal += c;
            }
        }
    }
    const denom = totalClicks > 0 ? totalClicks : inferredTotal;
    return DAY_LABELS.map((label, day) => {
        const count = map.get(day) || 0;
        return {
            day,
            label,
            count,
            share: calcShare(count, denom),
        };
    });
};

/**
 * Normalize sparse MongoDB 7×24 activity matrix cells into `{ cells: [{ day, hour, count }], maxCount }`.
 *
 * @param {Array<{ _id: { day: number, hour: number }, count: number }>} rows
 * @returns {{ cells: Array<{ day: number, hour: number, count: number }>, maxCount: number }}
 */
export const formatActivityMatrix = (rows = []) => {
    if (!Array.isArray(rows) || rows.length === 0) {
        return { cells: [], maxCount: 0 };
    }
    const cells = [];
    let maxCount = 0;
    for (const r of rows) {
        const day = Number(r?._id?.day) - 1; // MongoDB $dayOfWeek: 1=Sun..7=Sat -> 0..6
        const hour = Number(r?._id?.hour);
        const count = Number(r?.count) || 0;
        if (Number.isInteger(day) && day >= 0 && day <= 6 && Number.isInteger(hour) && hour >= 0 && hour <= 23 && count > 0) {
            cells.push({ day, hour, count });
            if (count > maxCount) maxCount = count;
        }
    }
    cells.sort((a, b) => (a.day - b.day) || (a.hour - b.hour));
    return { cells, maxCount };
};

const extractSafeText = (value) => {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLowerCase() === 'unknown') return null;
    return trimmed;
};

const formatClicksByCity = (rows = [], totalClicks = 0) => {
    if (!Array.isArray(rows)) return [];
    const formatted = [];
    for (const r of rows) {
        const rawCity = typeof r?._id === 'object' && r._id !== null ? r._id.city : r?._id;
        const city = extractSafeText(rawCity);
        if (!city) continue;
        const rawCountry = typeof r?._id === 'object' && r._id !== null ? r._id.country : r?.country;
        const country = extractSafeText(rawCountry) || 'Unspecified';
        const count = Number(r?.count) || 0;
        if (count <= 0) continue;
        formatted.push({
            _id: city,
            city,
            country,
            count,
            share: calcShare(count, totalClicks),
        });
    }
    return formatted;
};

const formatClicksByRegion = (rows = [], totalClicks = 0) => {
    if (!Array.isArray(rows)) return [];
    const formatted = [];
    for (const r of rows) {
        const rawRegion = typeof r?._id === 'object' && r._id !== null ? r._id.region : r?._id;
        const region = extractSafeText(rawRegion);
        if (!region) continue;
        const rawCountry = typeof r?._id === 'object' && r._id !== null ? r._id.country : r?.country;
        const country = extractSafeText(rawCountry) || 'Unspecified';
        const count = Number(r?.count) || 0;
        if (count <= 0) continue;
        formatted.push({
            _id: region,
            region,
            country,
            count,
            share: calcShare(count, totalClicks),
        });
    }
    return formatted;
};

const buildTimeOfDayBuckets = (clicksByHour = [], totalClicks = 0) => {
    const buckets = [
        { id: 'morning', label: 'Morning', range: '6 AM – 12 PM', count: 0 },
        { id: 'afternoon', label: 'Afternoon', range: '12 PM – 6 PM', count: 0 },
        { id: 'evening', label: 'Evening', range: '6 PM – 12 AM', count: 0 },
        { id: 'night', label: 'Night', range: '12 AM – 6 AM', count: 0 },
    ];
    for (const row of clicksByHour) {
        const h = Number(row?.hour);
        const c = Number(row?.count) || 0;
        if (h >= 6 && h < 12) buckets[0].count += c;
        else if (h >= 12 && h < 18) buckets[1].count += c;
        else if (h >= 18 && h < 24) buckets[2].count += c;
        else if (h >= 0 && h < 6) buckets[3].count += c;
    }
    const denom = totalClicks > 0 ? totalClicks : buckets.reduce((s, b) => s + b.count, 0);
    return buckets.map((b) => ({
        ...b,
        share: calcShare(b.count, denom),
    }));
};

const inferContinentsFromCountries = (clicksByCountry = [], totalClicks = 0) => {
    const map = new Map();
    for (const row of clicksByCountry) {
        const count = Number(row?.count) || 0;
        if (count <= 0) continue;
        const cont = inferContinentFromCountry(row?._id);
        if (!cont) continue;
        map.set(cont, (map.get(cont) || 0) + count);
    }
    return Array.from(map.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([_id, count]) => ({
            _id,
            count,
            share: calcShare(count, totalClicks),
        }));
};

const formatUtmMatrix = (rows = [], totalClicks = 0) => {
    if (!Array.isArray(rows)) return [];
    return rows.map((r) => {
        const clicks = Number(r?.clicks) || 0;
        return {
            source: r?._id?.source || null,
            medium: r?._id?.medium || null,
            campaign: r?._id?.campaign || null,
            clicks,
            uniqueVisitors: Number(r?.uniqueVisitors) || 0,
            share: calcShare(clicks, totalClicks),
        };
    });
};

const titleCaseWord = (str) => {
    if (!str || typeof str !== 'string') return '';
    return str.charAt(0).toUpperCase() + str.slice(1);
};

const formatInAppLabel = (key) => {
    const labels = {
        instagram: 'Instagram',
        tiktok: 'TikTok',
        facebook: 'Facebook',
        linkedin: 'LinkedIn',
        whatsapp: 'WhatsApp',
        telegram: 'Telegram',
        x: 'X (Twitter)',
        snapchat: 'Snapchat',
        reddit: 'Reddit',
        line: 'LINE',
        wechat: 'WeChat',
        standalone: 'Standalone Browser',
    };
    return labels[key] || titleCaseWord(key);
};

/**
 * Zero-Calculation Insights Engine.
 * Pre-computes velocity forecasts, engagement ratios, peak timing windows, audience snapshots,
 * link concentration (Complete View), and plain-English executive highlights so users never do math.
 */
export const buildAnalyticsInsights = ({
    summary,
    clicksByDate = [],
    clicksByHour = [],
    clicksByDayOfWeek = [],
    activityMatrix = { cells: [], maxCount: 0 },
    clicksByCountry = [],
    clicksByContinent = [],
    countriesReached = 0,
    clicksByDevice = [],
    clicksByInAppBrowser = [],
    clicksByChannel = [],
    clicksByLanguage = [],
    clicksByBotCategory = [],
    topLinks = null,
    zeroClickLinksCount = null,
    normalizedRange = 'all',
    retentionDays = 30,
    startDate = null,
    endDate = null,
    now = new Date(),
} = {}) => {
    const totalClicks = Number(summary?.totalClicks) || 0;
    const uniqueVisitors = Number(summary?.uniqueVisitors) || 0;
    const humanClicks = Number(summary?.humanClicks) || 0;
    const botClicks = Number(summary?.botClicks) || 0;
    const growthPercent = summary?.growthPercent ?? null;

    // 1. Velocity & 30-day forecast
    let windowDays;
    if (normalizedRange === '24h') {
        windowDays = 1;
    } else if (normalizedRange === '7d') {
        windowDays = Math.min(7, retentionDays);
    } else if (normalizedRange === '30d') {
        windowDays = Math.min(30, retentionDays);
    } else if (normalizedRange === '90d') {
        windowDays = Math.min(90, retentionDays);
    } else {
        const effEnd = endDate || now;
        if (clicksByDate.length > 0 && clicksByDate[0]?._id) {
            const firstDate = new Date(`${clicksByDate[0]._id}T00:00:00.000Z`);
            const spanDays = !Number.isNaN(firstDate.getTime())
                ? Math.ceil((effEnd.getTime() - firstDate.getTime()) / (24 * 60 * 60 * 1000))
                : clicksByDate.length;
            windowDays = Math.max(1, Math.min(spanDays, retentionDays));
        } else if (startDate) {
            const spanDays = Math.ceil((effEnd.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000));
            windowDays = Math.max(1, Math.min(spanDays, retentionDays));
        } else {
            windowDays = Math.max(1, Math.min(30, retentionDays));
        }
    }

    const avgClicksPerDay = totalClicks > 0 ? round1(totalClicks / windowDays) : 0;
    const avgClicksPerHour = totalClicks > 0 ? round1(totalClicks / (windowDays * 24)) : 0;
    const projected30DayClicks = totalClicks > 0 ? Math.round((totalClicks / windowDays) * 30) : 0;
    const activeDaysCount = clicksByDate.filter((d) => (Number(d?.count) || 0) > 0).length;

    let bestDay = null;
    for (const d of clicksByDate) {
        const count = Number(d?.count) || 0;
        if (count > 0 && (!bestDay || count > bestDay.count)) {
            bestDay = { date: d._id, count };
        }
    }

    let trendDirection = 'new';
    if (totalClicks > 0 && growthPercent !== null) {
        if (growthPercent >= 25) trendDirection = 'surging';
        else if (growthPercent >= 5) trendDirection = 'growing';
        else if (growthPercent <= -10) trendDirection = 'cooling';
        else trendDirection = 'steady';
    }

    const velocity = {
        avgClicksPerDay,
        avgClicksPerHour,
        projected30DayClicks,
        activeDaysCount,
        bestDay,
        trendDirection,
    };

    // 2. Engagement & Bot Quality
    const privacyRestrictedClicks = Number(summary?.privacyRestrictedClicks) || 0;
    const rawHashedClicks = summary?.hashedClicks;
    const hasExplicitHashedClicks = typeof rawHashedClicks === 'number' && !Number.isNaN(rawHashedClicks);
    const hashedClicks = hasExplicitHashedClicks
        ? rawHashedClicks
        : (uniqueVisitors > 0 ? Math.max(uniqueVisitors, totalClicks - privacyRestrictedClicks) : 0);
    const hasVisitorHashData = hashedClicks > 0 || uniqueVisitors > 0;
    const identifiableClicks = hasVisitorHashData
        ? Math.max(uniqueVisitors, hashedClicks)
        : 0;
    const repeatClicks = hasVisitorHashData ? Math.max(0, identifiableClicks - uniqueVisitors) : 0;
    const repeatRate = identifiableClicks > 0 ? round1((repeatClicks / identifiableClicks) * 100) : 0;
    const clicksPerVisitor = uniqueVisitors > 0 ? round2(identifiableClicks / uniqueVisitors) : 0;
    const uniqueRate = identifiableClicks > 0 ? round1((uniqueVisitors / identifiableClicks) * 100) : 0;
    const humanRate = totalClicks > 0 ? round1((humanClicks / totalClicks) * 100) : 0;
    const botRate = totalClicks > 0 ? round1((botClicks / totalClicks) * 100) : 0;
    const topBotEntry = clicksByBotCategory[0] || null;
    const topBotCategory = topBotEntry
        ? {
            category: topBotEntry._id,
            share: topBotEntry.share,
            count: topBotEntry.count,
        }
        : null;

    // Composite Audience Quality Score (0-100): blends human share, unique reach, and active consistency
    const qualityScore = totalClicks > 0
        ? Math.min(
            100,
            Math.round(
                humanRate * 0.6 +
                (hasVisitorHashData ? Math.min(100, uniqueRate) * 0.25 : 20) +
                Math.min(15, activeDaysCount * 3)
            )
        )
        : 0;
    const qualityLabel = qualityScore >= 85
        ? 'Excellent'
        : qualityScore >= 65
            ? 'Strong'
            : qualityScore >= 40
                ? 'Growing'
                : 'Early';

    const engagement = {
        hasVisitorHashData,
        repeatClicks,
        repeatRate,
        clicksPerVisitor,
        uniqueRate,
        humanRate,
        botRate,
        qualityScore,
        qualityLabel,
        topBotCategory,
    };

    // 3. Timing & Weekday vs Weekend
    let peakHourRow = null;
    for (const h of clicksByHour) {
        if (h.count > 0 && (!peakHourRow || h.count > peakHourRow.count)) {
            peakHourRow = h;
        }
    }
    const peakHour = peakHourRow
        ? {
            hour: peakHourRow.hour,
            label: formatHourWindow(peakHourRow.hour),
            count: peakHourRow.count,
            share: peakHourRow.share,
        }
        : null;

    let peakDayRow = null;
    for (const d of clicksByDayOfWeek) {
        if (d.count > 0 && (!peakDayRow || d.count > peakDayRow.count)) {
            peakDayRow = d;
        }
    }
    const peakDay = peakDayRow
        ? {
            day: peakDayRow.day,
            label: peakDayRow.label,
            count: peakDayRow.count,
            share: peakDayRow.share,
        }
        : null;

    let bestSlot = null;
    for (const cell of activityMatrix?.cells || []) {
        if (cell.count > 0 && (!bestSlot || cell.count > bestSlot.count)) {
            bestSlot = cell;
        }
    }
    let bestWindowLabel = null;
    if (bestSlot) {
        bestWindowLabel = `${FULL_DAY_LABELS[bestSlot.day]}s · ${formatHourWindow(bestSlot.hour)}`;
    } else if (peakDay && peakHour) {
        bestWindowLabel = `${FULL_DAY_LABELS[peakDay.day]}s · ${peakHour.label}`;
    }

    let weekdayClicks = 0;
    let weekendClicks = 0;
    for (const d of clicksByDayOfWeek) {
        if (d.day === 0 || d.day === 6) weekendClicks += d.count;
        else weekdayClicks += d.count;
    }
    const weekdayShare = totalClicks > 0 ? round1((weekdayClicks / totalClicks) * 100) : 0;
    const weekendShare = totalClicks > 0 ? round1((weekendClicks / totalClicks) * 100) : 0;
    const weekdayVsWeekendRatio = totalClicks > 0 && weekendClicks > 0
        ? round2((weekdayClicks / 5) / (weekendClicks / 2))
        : null;

    const timeOfDay = buildTimeOfDayBuckets(clicksByHour, totalClicks);
    const peakTimeOfDay = timeOfDay.reduce(
        (best, cur) => (cur.count > (best?.count || 0) ? cur : best),
        null
    );

    const timing = {
        peakHour,
        peakDay,
        bestWindowLabel,
        weekdayShare,
        weekendShare,
        weekdayVsWeekendRatio,
        timeOfDay,
        peakTimeOfDay: peakTimeOfDay && peakTimeOfDay.count > 0 ? peakTimeOfDay : null,
    };

    // 4. Audience Snapshot
    let mobileClicks = 0;
    let desktopClicks = 0;
    let tabletClicks = 0;
    for (const dev of clicksByDevice) {
        const key = String(dev?._id || '').toLowerCase();
        if (key === 'mobile') mobileClicks += dev.count;
        else if (key === 'tablet') tabletClicks += dev.count;
        else if (key === 'desktop') desktopClicks += dev.count;
    }
    const mobileShare = calcShare(mobileClicks, totalClicks);
    const desktopShare = calcShare(desktopClicks, totalClicks);
    const tabletShare = calcShare(tabletClicks, totalClicks);

    const topCountryRow = clicksByCountry.find((c) => c?._id && c._id !== 'Unknown') || null;
    const topCountry = topCountryRow
        ? { name: topCountryRow._id, share: topCountryRow.share, count: topCountryRow.count }
        : null;

    const resolvedCountriesReached = countriesReached > 0
        ? countriesReached
        : clicksByCountry.filter((c) => c?._id && c._id !== 'Unknown').length;
    const continentsReached = clicksByContinent.filter((c) => c?._id && c._id !== 'Unknown').length;

    const inAppEntries = clicksByInAppBrowser.filter((b) => b?._id && b._id !== 'standalone');
    const topInAppRow = inAppEntries[0] || null;
    const topInAppBrowser = topInAppRow
        ? { name: topInAppRow._id, share: topInAppRow.share, count: topInAppRow.count }
        : null;
    const inAppClicks = inAppEntries.reduce((sum, b) => sum + (Number(b.count) || 0), 0);
    const inAppShare = calcShare(inAppClicks, totalClicks);

    const topChannelRow = clicksByChannel[0] || null;
    const topChannel = topChannelRow
        ? { name: topChannelRow._id, share: topChannelRow.share, count: topChannelRow.count }
        : null;

    const topLangRow = clicksByLanguage[0] || null;
    const topLanguage = topLangRow
        ? { code: topLangRow._id, share: topLangRow.share, count: topLangRow.count }
        : null;

    const audience = {
        mobileShare,
        desktopShare,
        tabletShare,
        topCountry,
        countriesReached: resolvedCountriesReached,
        continentsReached,
        topInAppBrowser,
        inAppShare,
        topChannel,
        topLanguage,
    };

    // 5. Link Concentration (Complete View only)
    const concentration = Array.isArray(topLinks)
        ? {
            top1LinkShare: topLinks[0]?.share ?? 0,
            top3LinksShare: Math.min(100, round1(topLinks.slice(0, 3).reduce((sum, l) => sum + (Number(l.share) || 0), 0))),
            zeroClickLinksCount: Number(zeroClickLinksCount) || 0,
        }
        : null;

    // 6. Plain-English Executive Highlights (zero math required!)
    const highlights = [];

    if (totalClicks === 0) {
        highlights.push({
            id: 'getting-started',
            category: 'velocity',
            title: 'Ready for Insights',
            metric: '0 clicks yet',
            detail: 'Share your short link or QR code to unlock best-time recommendations, traffic quality, and 30-day forecasts.',
            tone: 'blue',
        });
    } else {
        if (bestWindowLabel) {
            const liftNote = weekdayVsWeekendRatio !== null
                ? (weekdayVsWeekendRatio >= 1.15
                    ? `Weekdays average ${weekdayVsWeekendRatio}× more daily clicks than weekends.`
                    : weekdayVsWeekendRatio <= 0.85
                        ? `Weekends outperform weekdays (${weekendShare}% of total clicks).`
                        : `Traffic stays balanced across weekdays (${weekdayShare}%) and weekends (${weekendShare}%).`)
                : `${peakDay ? `${peakDay.share}% of clicks arrive on ${peakDay.label}.` : 'Consistent click timing.'}`;
            highlights.push({
                id: 'best-time',
                category: 'timing',
                title: 'Best Time to Share',
                metric: bestWindowLabel,
                detail: liftNote,
                tone: 'blue',
            });
        }

        const paceTone = trendDirection === 'surging' || trendDirection === 'growing'
            ? 'emerald'
            : trendDirection === 'cooling'
                ? 'rose'
                : 'violet';
        const paceDetail = growthPercent !== null
            ? `${avgClicksPerDay}/day avg · ${growthPercent >= 0 ? '+' : ''}${growthPercent}% vs previous period (${trendDirection}).`
            : `${avgClicksPerDay}/day avg across ${activeDaysCount} active day${activeDaysCount === 1 ? '' : 's'}.`;
        highlights.push({
            id: 'pace-forecast',
            category: 'velocity',
            title: '30-Day Pace Forecast',
            metric: `~${projected30DayClicks.toLocaleString()} clicks/mo`,
            detail: paceDetail,
            tone: paceTone,
        });

        highlights.push({
            id: 'audience-quality',
            category: 'engagement',
            title: 'Traffic Quality',
            metric: hasVisitorHashData
                ? `${humanRate}% human · ${repeatRate}% repeat`
                : `${humanRate}% human · ${qualityLabel}`,
            detail: hasVisitorHashData && uniqueVisitors > 0
                ? `${clicksPerVisitor} clicks per visitor (${uniqueVisitors.toLocaleString()} unique).${botClicks > 0 && topBotCategory ? ` Top automated source: ${topBotCategory.category.replace('_', ' ')} (${topBotCategory.share}%).` : ''}`
                : `${humanClicks.toLocaleString()} verified human click${humanClicks === 1 ? '' : 's'} recorded cleanly without tracking cookies.`,
            tone: humanRate >= 85 ? 'emerald' : 'amber',
        });

        if (topChannel) {
            const appNote = topInAppBrowser && inAppShare >= 10
                ? `${inAppShare}% open inside apps (led by ${formatInAppLabel(topInAppBrowser.name)} at ${topInAppBrowser.share}%).`
                : `Majority open directly in standalone browsers.`;
            highlights.push({
                id: 'traffic-leader',
                category: 'traffic',
                title: 'Top Traffic Driver',
                metric: `${titleCaseWord(topChannel.name)} (${topChannel.share}%)`,
                detail: appNote,
                tone: 'violet',
            });
        }

        if (topCountry) {
            highlights.push({
                id: 'global-reach',
                category: 'audience',
                title: 'Audience & Devices',
                metric: `${topCountry.name} (${topCountry.share}%)`,
                detail: `Reached ${resolvedCountriesReached} countr${resolvedCountriesReached === 1 ? 'y' : 'ies'} · ${mobileShare}% mobile, ${desktopShare}% desktop.`,
                tone: 'blue',
            });
        }

        if (concentration && topLinks && topLinks.length > 0) {
            const leader = topLinks[0];
            const leaderSlug = leader.customAlias || leader.shortId;
            highlights.push({
                id: 'link-concentration',
                category: 'concentration',
                title: 'Top Link Share',
                metric: `${concentration.top1LinkShare}% on /${leaderSlug}`,
                detail: `Top 3 links drive ${concentration.top3LinksShare}% of traffic${concentration.zeroClickLinksCount > 0 ? ` · ${concentration.zeroClickLinksCount} link${concentration.zeroClickLinksCount === 1 ? '' : 's'} with 0 clicks.` : '.'}`,
                tone: concentration.top1LinkShare >= 75 ? 'amber' : 'emerald',
            });
        }
    }

    return {
        velocity,
        engagement,
        timing,
        audience,
        concentration,
        highlights,
    };
};

const applyPrivateRevalidationHeaders = (res) => {
    res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
    res.removeHeader('Pragma');
    res.removeHeader('Expires');
    res.setHeader('Surrogate-Control', 'no-store');
};

const readCompressedRedisCache = async (cacheKey, label) => {
    let cached = await redisGet(cacheKey);
    if (typeof cached === 'string' && cached.startsWith('gzip:')) {
        try {
            const buffer = Buffer.from(cached.slice(5), 'base64');
            const decompressed = await gunzipAsync(buffer);
            cached = JSON.parse(decompressed.toString());
        } catch (err) {
            logger.warn(`[Analytics] Failed to decompress cache for ${label}: ${err.message}`);
            cached = null;
        }
    }
    return cached;
};

const writeCompressedRedisCache = (cacheKey, payload, label) => {
    (async () => {
        try {
            const ttl = applyJitter(ANALYTICS_TTL, 0.15);
            const payloadString = JSON.stringify(payload);
            if (payloadString.length > 50000) {
                const compressed = await gzipAsync(payloadString);
                await redisSet(cacheKey, ttl, 'gzip:' + compressed.toString('base64'));
            } else {
                await redisSet(cacheKey, ttl, payload);
            }
        } catch (err) {
            logger.warn(`[Analytics] Cache set failed for ${label}: ${err.message}`);
        }
    })();
};

/**
 * Shared MongoDB $facet branches used by both Overview and Individual Link aggregations.
 * Uses memory-safe multi-stage $group (no unbounded $addToSet arrays) to stay within OCI RAM & 16MB BSON limits.
 */
const buildSharedFacetStages = (validTz) => ({
    summaryCounts: [
        {
            $group: {
                _id: null,
                totalClicks: { $sum: 1 },
                botClicks: { $sum: { $cond: [{ $eq: ['$isBot', true] }, 1, 0] } },
                humanClicks: { $sum: { $cond: [{ $ne: ['$isBot', true] }, 1, 0] } },
                privacyRestrictedClicks: {
                    $sum: { $cond: [{ $eq: ['$privacyRestricted', true] }, 1, 0] },
                },
                hashedClicks: {
                    $sum: {
                        $cond: [{ $eq: [{ $type: '$visitorHash' }, 'string'] }, 1, 0],
                    },
                },
            },
        },
    ],
    uniqueVisitors: [
        { $match: { visitorHash: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$visitorHash' } },
        { $count: 'count' },
    ],
    clicksByDate: [
        {
            $group: {
                _id: {
                    date: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp', timezone: validTz } },
                    visitor: { $ifNull: ['$visitorHash', null] },
                },
                clicks: { $sum: 1 },
            },
        },
        {
            $group: {
                _id: '$_id.date',
                count: { $sum: '$clicks' },
                uniqueCount: {
                    $sum: { $cond: [{ $eq: [{ $type: '$_id.visitor' }, 'string'] }, 1, 0] },
                },
            },
        },
        { $sort: { _id: 1 } },
    ],
    clicksByHour: [
        {
            $group: {
                _id: { $hour: { date: '$timestamp', timezone: validTz } },
                count: { $sum: 1 },
            },
        },
        { $sort: { _id: 1 } },
    ],
    clicksByDayOfWeek: [
        {
            $group: {
                _id: { $dayOfWeek: { date: '$timestamp', timezone: validTz } },
                count: { $sum: 1 },
            },
        },
        { $sort: { _id: 1 } },
    ],
    activityMatrix: [
        {
            $group: {
                _id: {
                    day: { $dayOfWeek: { date: '$timestamp', timezone: validTz } },
                    hour: { $hour: { date: '$timestamp', timezone: validTz } },
                },
                count: { $sum: 1 },
            },
        },
    ],
    clicksByContinent: [
        { $match: { continent: { $exists: true, $type: 'string', $nin: ['', 'Unknown'] } } },
        { $group: { _id: '$continent', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 7 },
    ],
    clicksByCountry: [
        { $group: { _id: { $ifNull: ['$country', 'Unknown'] }, count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 15 },
    ],
    countriesReached: [
        { $match: { country: { $exists: true, $type: 'string', $nin: ['', 'Unknown'] } } },
        { $group: { _id: '$country' } },
        { $count: 'count' },
    ],
    clicksByRegion: [
        { $match: { region: { $exists: true, $type: 'string', $nin: ['', 'Unknown'] } } },
        {
            $group: {
                _id: { region: '$region', country: { $ifNull: ['$country', 'Unknown'] } },
                count: { $sum: 1 },
            },
        },
        { $sort: { count: -1 } },
        { $limit: 15 },
    ],
    clicksByCity: [
        { $match: { city: { $exists: true, $type: 'string', $nin: ['', 'Unknown'] } } },
        {
            $group: {
                _id: { city: '$city', country: { $ifNull: ['$country', 'Unknown'] } },
                count: { $sum: 1 },
            },
        },
        { $sort: { count: -1 } },
        { $limit: 15 },
    ],
    clicksByTimezone: [
        { $match: { timezone: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$timezone', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 12 },
    ],
    clicksByDevice: [
        { $group: { _id: { $ifNull: ['$device', 'Desktop'] }, count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 6 },
    ],
    clicksByDeviceVendor: [
        { $match: { deviceVendor: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$deviceVendor', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
    ],
    clicksByOS: [
        { $group: { _id: { $ifNull: ['$os', 'Unknown'] }, count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 8 },
    ],
    clicksByBrowser: [
        { $group: { _id: { $ifNull: ['$browser', 'Unknown'] }, count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 8 },
    ],
    clicksByInAppBrowser: [
        { $group: { _id: { $ifNull: ['$inAppBrowser', 'standalone'] }, count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 12 },
    ],
    clicksByProtocol: [
        { $match: { httpProtocol: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$httpProtocol', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 5 },
    ],
    clicksByBotCategory: [
        { $match: { isBot: true } },
        { $group: { _id: { $ifNull: ['$botCategory', 'scraper_other'] }, count: { $sum: 1 } } },
        { $sort: { count: -1 } },
    ],
    clicksByReferrer: [
        {
            $group: {
                _id: {
                    $cond: [
                        { $eq: [{ $ifNull: ['$referrer', ''] }, ''] },
                        'direct',
                        '$referrer',
                    ],
                },
                count: { $sum: 1 },
            },
        },
        { $sort: { count: -1 } },
        { $limit: 10 },
    ],
    clicksByChannel: [
        {
            $group: {
                _id: {
                    $ifNull: [
                        '$channel',
                        {
                            $cond: [
                                {
                                    $or: [
                                        { $eq: [{ $ifNull: ['$referrer', ''] }, ''] },
                                        { $eq: ['$referrer', 'direct'] },
                                    ],
                                },
                                'direct',
                                'referral',
                            ],
                        },
                    ],
                },
                count: { $sum: 1 },
            },
        },
        { $sort: { count: -1 } },
    ],
    clicksByEntryType: [
        { $group: { _id: { $ifNull: ['$entryType', 'redirect'] }, count: { $sum: 1 } } },
        { $sort: { count: -1 } },
    ],
    clicksByDeviceMatch: [
        { $match: { deviceMatchType: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$deviceMatchType', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
    ],
    clicksByTimeMatch: [
        { $match: { timeMatchType: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$timeMatchType', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
    ],
    clicksByUtmSource: [
        { $match: { utmSource: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$utmSource', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
    ],
    clicksByUtmMedium: [
        { $match: { utmMedium: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$utmMedium', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
    ],
    clicksByUtmCampaign: [
        { $match: { utmCampaign: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$utmCampaign', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
    ],
    clicksByUtmTerm: [
        { $match: { utmTerm: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$utmTerm', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
    ],
    clicksByUtmContent: [
        { $match: { utmContent: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$utmContent', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
    ],
    utmMatrix: [
        {
            $match: {
                $or: [
                    { utmSource: { $exists: true, $type: 'string', $ne: '' } },
                    { utmMedium: { $exists: true, $type: 'string', $ne: '' } },
                    { utmCampaign: { $exists: true, $type: 'string', $ne: '' } },
                ],
            },
        },
        {
            $group: {
                _id: {
                    source: { $ifNull: ['$utmSource', null] },
                    medium: { $ifNull: ['$utmMedium', null] },
                    campaign: { $ifNull: ['$utmCampaign', null] },
                    visitor: { $ifNull: ['$visitorHash', null] },
                },
                clicks: { $sum: 1 },
            },
        },
        {
            $group: {
                _id: {
                    source: '$_id.source',
                    medium: '$_id.medium',
                    campaign: '$_id.campaign',
                },
                clicks: { $sum: '$clicks' },
                uniqueVisitors: {
                    $sum: { $cond: [{ $eq: [{ $type: '$_id.visitor' }, 'string'] }, 1, 0] },
                },
            },
        },
        { $sort: { clicks: -1 } },
        { $limit: 15 },
    ],
    clicksByLanguage: [
        { $match: { language: { $exists: true, $type: 'string', $ne: '' } } },
        { $group: { _id: '$language', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
    ],
});

/**
 * Hydrate all shared breakdown arrays with pre-computed shares from an aggregation $facet result.
 */
const hydrateSharedBreakdowns = (aggResult, totalClicks, botClicks) => {
    const rawCountries = aggResult?.clicksByCountry || aggResult?.clicksByLocation || [];
    const clicksByCountry = attachShares(rawCountries, totalClicks);
    const explicitContinents = attachShares(aggResult?.clicksByContinent, totalClicks).filter(
        (c) => extractSafeText(c._id)
    );
    const clicksByContinent =
        explicitContinents.length > 0
            ? explicitContinents
            : inferContinentsFromCountries(clicksByCountry, totalClicks);

    return {
        clicksByDate: aggResult?.clicksByDate || [],
        clicksByHour: formatClicksByHour(aggResult?.clicksByHour, totalClicks),
        clicksByDayOfWeek: formatClicksByDayOfWeek(aggResult?.clicksByDayOfWeek, totalClicks),
        activityMatrix: formatActivityMatrix(aggResult?.activityMatrix),
        clicksByContinent,
        clicksByCountry,
        clicksByRegion: formatClicksByRegion(aggResult?.clicksByRegion, totalClicks),
        clicksByCity: formatClicksByCity(aggResult?.clicksByCity, totalClicks),
        clicksByTimezone: attachShares(aggResult?.clicksByTimezone, totalClicks).filter((t) => extractSafeText(t._id)),
        clicksByDevice: attachShares(aggResult?.clicksByDevice, totalClicks),
        clicksByDeviceVendor: attachShares(aggResult?.clicksByDeviceVendor, totalClicks).filter((v) => extractSafeText(v._id)),
        clicksByOS: attachShares(aggResult?.clicksByOS, totalClicks),
        clicksByBrowser: attachShares(aggResult?.clicksByBrowser, totalClicks),
        clicksByInAppBrowser: attachShares(aggResult?.clicksByInAppBrowser, totalClicks),
        clicksByProtocol: attachShares(aggResult?.clicksByProtocol, totalClicks).filter((p) => extractSafeText(p._id)),
        clicksByBotCategory: attachShares(aggResult?.clicksByBotCategory, botClicks),
        clicksByReferrer: attachShares(aggResult?.clicksByReferrer, totalClicks),
        clicksByChannel: attachShares(aggResult?.clicksByChannel, totalClicks),
        clicksByEntryType: attachShares(aggResult?.clicksByEntryType, totalClicks),
        clicksByDeviceMatch: attachShares(aggResult?.clicksByDeviceMatch, totalClicks).filter((d) => extractSafeText(d._id)),
        clicksByTimeMatch: attachShares(aggResult?.clicksByTimeMatch, totalClicks).filter((t) => extractSafeText(t._id)),
        clicksByUtmSource: attachShares(aggResult?.clicksByUtmSource, totalClicks).filter((u) => extractSafeText(u._id)),
        clicksByUtmMedium: attachShares(aggResult?.clicksByUtmMedium, totalClicks).filter((u) => extractSafeText(u._id)),
        clicksByUtmCampaign: attachShares(aggResult?.clicksByUtmCampaign, totalClicks).filter((u) => extractSafeText(u._id)),
        clicksByUtmTerm: attachShares(aggResult?.clicksByUtmTerm, totalClicks).filter((u) => extractSafeText(u._id)),
        clicksByUtmContent: attachShares(aggResult?.clicksByUtmContent, totalClicks).filter((u) => extractSafeText(u._id)),
        utmMatrix: formatUtmMatrix(aggResult?.utmMatrix, totalClicks),
        clicksByLanguage: attachShares(aggResult?.clicksByLanguage, totalClicks).filter((l) => extractSafeText(l._id)),
        countriesReached: Number(aggResult?.countriesReached?.[0]?.count) || 0,
    };
};

const findAuthorizedUrl = async (shortId, req) => {
    const userId = req.user._id;
    const isAdmin = req.user.role === 'admin' || req.user.role === 'master_admin';

    if (isAdmin) {
        return Url.findOne({
            $or: [{ shortId }, { customAlias: shortId }],
        }).populate('createdBy', 'email username').lean();
    }

    return Url.findOne({
        $or: [{ shortId }, { customAlias: shortId }],
        createdBy: userId,
    }).lean();
};

/**
 * Build hybrid owner match condition covering BOTH new Analytics docs (indexed by ownerId)
 * and legacy Analytics docs without ownerId (indexed by urlId $in bounded userUrlIds).
 * On Azure Cosmos DB for MongoDB API, querying `{ ownerId: null }` can miss documents where
 * `ownerId` is undefined; when `isBoundedUrlList` is true, `{ urlId: { $in: urlIds } }`
 * cleanly covers 100% of legacy & new docs using the `urlId_1_timestamp_-1` index.
 */
const buildOverviewMatchConditions = ({
    userId,
    urlIds,
    isBoundedUrlList = true,
    startDate,
    endDate,
    exclusiveEnd = false,
    excludeBots = false,
}) => {
    const ownerObjectId = mongoose.Types.ObjectId.isValid(userId)
        ? new mongoose.Types.ObjectId(String(userId))
        : userId;
    const conditions = isBoundedUrlList
        ? { urlId: { $in: urlIds } }
        : {
            $or: [
                { ownerId: ownerObjectId },
                { urlId: { $in: urlIds } },
            ],
        };

    if (startDate || endDate) {
        conditions.timestamp = {};
        if (startDate) conditions.timestamp.$gte = startDate;
        if (endDate) {
            if (exclusiveEnd) conditions.timestamp.$lt = endDate;
            else conditions.timestamp.$lte = endDate;
        }
    }

    if (excludeBots) {
        conditions.isBot = { $ne: true };
    }

    return conditions;
};

/**
 * Complete Account-Wide Analytics View.
 * GET /api/analytics/overview
 */
export const getOverviewAnalytics = async (req, res) => {
    try {
        const userId = req.user._id;
        const userIdStr = String(userId);
        const now = new Date();

        const { tier, retentionDays, retentionDate } = resolveRetentionPolicy(req, now);
        const parsedRange = parseAnalyticsDateRange({
            range: req.query.range,
            from: req.query.from,
            to: req.query.to,
            retentionDate,
            now,
        });
        const { normalizedRange, startDate, endDate, fromKey, toKey } = parsedRange;
        const retentionClamped = parsedRange.retentionClamped ||
            (normalizedRange === 'all' && retentionDays < ANALYTICS_MAX_TTL_DAYS);
        const excludeBots = req.query.excludeBots === 'true';
        const validTz = resolveValidTimezone(req);

        // O(1) versioned Redis cache key (invalidated via ls:analytics:ver:<userId>)
        const userVerRaw = await redisGet(`ls:analytics:ver:${userIdStr}`).catch(() => null);
        const userVer = userVerRaw ?? '0';
        const cacheKey = `ls:analytics:overview:${userIdStr}:v${userVer}:${tier}:${encodeURIComponent(validTz)}:${normalizedRange}:${encodeURIComponent(fromKey)}:${encodeURIComponent(toKey)}:${excludeBots ? 'nobots' : 'all'}`;

        const cached = await readCompressedRedisCache(cacheKey, `overview:${userIdStr}`);
        if (cached) {
            applyPrivateRevalidationHeaders(res);
            return res.json(cached);
        }

        const payload = await coalesceInflight(inflightOverview, cacheKey, async () => {
            // 1. Fetch user's URLs using the existing `createdBy_1_createdAt_-1` index
            //    (single-field sort required for Azure Cosmos DB MongoDB API compatibility)
            const userUrls = await Url.find({ createdBy: userId })
                .sort({ createdAt: -1 })
                .limit(MAX_OVERVIEW_URLS)
                .select('_id shortId customAlias title originalUrl clicks isActive expiresAt createdAt')
                .lean();

            const isBoundedUrlList = userUrls.length < MAX_OVERVIEW_URLS;

            let totalLinksCount = userUrls.length;
            let activeLinksCount = userUrls.filter(
                (u) => u.isActive !== false && (!u.expiresAt || new Date(u.expiresAt) > now)
            ).length;
            let zeroClickLinksCount = userUrls.filter((u) => !u.clicks || u.clicks === 0).length;

            if (!isBoundedUrlList) {
                const [exactTotal, exactActive, exactZero] = await Promise.all([
                    Url.countDocuments({ createdBy: userId }),
                    Url.countDocuments({
                        createdBy: userId,
                        isActive: { $ne: false },
                        $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
                    }),
                    Url.countDocuments({ createdBy: userId, clicks: { $lte: 0 } }),
                ]);
                totalLinksCount = exactTotal;
                activeLinksCount = exactActive;
                zeroClickLinksCount = exactZero;
            }

            // Sort links by clicks desc (then recency) in memory for the switcher dropdown
            const linksList = [...userUrls]
                .sort((a, b) => (Number(b.clicks) || 0) - (Number(a.clicks) || 0))
                .slice(0, MAX_LINKS_LIST)
                .map((u) => ({
                    _id: u._id,
                    shortId: u.shortId,
                    customAlias: u.customAlias || null,
                    title: u.title || null,
                    originalUrl: u.originalUrl,
                    clicks: Number(u.clicks) || 0,
                    isActive: u.isActive !== false,
                }));

            const meta = {
                tier,
                retentionDays,
                retentionClamped,
                range: normalizedRange,
                tz: validTz,
                excludeBots,
                privacyMode: PRIVACY_MODE,
            };

            // Fast-path for accounts with zero links — zero Analytics scans!
            if (userUrls.length === 0) {
                const emptySummary = {
                    totalClicks: 0,
                    uniqueVisitors: 0,
                    hashedClicks: 0,
                    humanClicks: 0,
                    botClicks: 0,
                    privacyRestrictedClicks: 0,
                    activeLinksCount: 0,
                    totalLinksCount: 0,
                    avgClicksPerLink: 0,
                    previousPeriodClicks: null,
                    growthPercent: null,
                };
                const emptyBreakdowns = hydrateSharedBreakdowns({}, 0, 0);
                const emptyOverview = {
                    summary: emptySummary,
                    ...emptyBreakdowns,
                    topLinks: [],
                    linksList: [],
                    insights: buildAnalyticsInsights({
                        summary: emptySummary,
                        ...emptyBreakdowns,
                        topLinks: [],
                        zeroClickLinksCount: 0,
                        normalizedRange,
                        retentionDays,
                        startDate,
                        endDate,
                        now,
                    }),
                    meta,
                };
                delete emptyOverview.countriesReached;
                writeCompressedRedisCache(cacheKey, emptyOverview, `overview:${userIdStr}`);
                return emptyOverview;
            }

            const urlIds = userUrls.map((u) => u._id);
            const urlMap = new Map(userUrls.map((u) => [String(u._id), u]));

            const currentMatch = buildOverviewMatchConditions({
                userId,
                urlIds,
                isBoundedUrlList,
                startDate,
                endDate,
                excludeBots,
            });

            const prevWindow = computePreviousPeriodWindow({
                normalizedRange,
                startDate,
                endDate,
                retentionDate,
                fromKey,
                now,
            });

            const buildOverviewPipeline = (tz) => [
                { $match: currentMatch },
                {
                    $facet: {
                        ...buildSharedFacetStages(tz),
                        topLinks: [
                            {
                                $group: {
                                    _id: {
                                        urlId: '$urlId',
                                        visitor: { $ifNull: ['$visitorHash', null] },
                                    },
                                    clicks: { $sum: 1 },
                                },
                            },
                            {
                                $group: {
                                    _id: '$_id.urlId',
                                    clicks: { $sum: '$clicks' },
                                    uniqueVisitors: {
                                        $sum: {
                                            $cond: [{ $eq: [{ $type: '$_id.visitor' }, 'string'] }, 1, 0],
                                        },
                                    },
                                },
                            },
                            { $sort: { clicks: -1 } },
                            { $limit: 10 },
                        ],
                    },
                },
            ];

            const prevPromise = prevWindow
                ? Analytics.aggregate([
                    {
                        $match: buildOverviewMatchConditions({
                            userId,
                            urlIds,
                            isBoundedUrlList,
                            startDate: prevWindow.startDate,
                            endDate: prevWindow.endDate,
                            exclusiveEnd: true,
                            excludeBots,
                        }),
                    },
                    { $count: 'count' },
                ])
                : Promise.resolve(null);

            const [{ aggResult, effectiveTz }, prevResult] = await Promise.all([
                runAnalyticsFacetWithTzFallback(buildOverviewPipeline, validTz),
                prevPromise,
            ]);
            meta.tz = effectiveTz;

            const counts = aggResult?.summaryCounts?.[0] || {};
            const totalClicks = Number(counts.totalClicks) || 0;
            const humanClicks = Number(counts.humanClicks) || 0;
            const botClicks = Number(counts.botClicks) || 0;
            const privacyRestrictedClicks = Number(counts.privacyRestrictedClicks) || 0;
            const hashedClicks = Number(counts.hashedClicks) || 0;
            const uniqueVisitors = Number(aggResult?.uniqueVisitors?.[0]?.count) || 0;
            const previousPeriodClicks = prevWindow ? (Number(prevResult?.[0]?.count) || 0) : null;
            const growthPercent = computeGrowthPercent(totalClicks, previousPeriodClicks);
            const avgClicksPerLink = totalLinksCount > 0
                ? Math.round((totalClicks / totalLinksCount) * 10) / 10
                : 0;

            const topLinks = (aggResult?.topLinks || [])
                .map((row) => {
                    const urlDoc = urlMap.get(String(row._id));
                    if (!urlDoc) return null;
                    const clicks = Number(row.clicks) || 0;
                    return {
                        urlId: urlDoc._id,
                        shortId: urlDoc.shortId,
                        customAlias: urlDoc.customAlias || null,
                        title: urlDoc.title || null,
                        originalUrl: urlDoc.originalUrl,
                        clicks,
                        uniqueVisitors: Number(row.uniqueVisitors) || 0,
                        share: calcShare(clicks, totalClicks),
                    };
                })
                .filter(Boolean);

            const summary = {
                totalClicks,
                uniqueVisitors,
                hashedClicks,
                humanClicks,
                botClicks,
                privacyRestrictedClicks,
                activeLinksCount,
                totalLinksCount,
                avgClicksPerLink,
                previousPeriodClicks,
                growthPercent,
            };

            const shared = hydrateSharedBreakdowns(aggResult, totalClicks, botClicks);
            const insights = buildAnalyticsInsights({
                summary,
                ...shared,
                topLinks,
                zeroClickLinksCount,
                normalizedRange,
                retentionDays,
                startDate,
                endDate,
                now,
            });

            const computed = {
                summary,
                clicksByDate: shared.clicksByDate,
                clicksByHour: shared.clicksByHour,
                clicksByDayOfWeek: shared.clicksByDayOfWeek,
                activityMatrix: shared.activityMatrix,
                topLinks,
                clicksByContinent: shared.clicksByContinent,
                clicksByCountry: shared.clicksByCountry,
                clicksByRegion: shared.clicksByRegion,
                clicksByCity: shared.clicksByCity,
                clicksByTimezone: shared.clicksByTimezone,
                clicksByDevice: shared.clicksByDevice,
                clicksByDeviceVendor: shared.clicksByDeviceVendor,
                clicksByOS: shared.clicksByOS,
                clicksByBrowser: shared.clicksByBrowser,
                clicksByInAppBrowser: shared.clicksByInAppBrowser,
                clicksByProtocol: shared.clicksByProtocol,
                clicksByBotCategory: shared.clicksByBotCategory,
                clicksByReferrer: shared.clicksByReferrer,
                clicksByChannel: shared.clicksByChannel,
                clicksByEntryType: shared.clicksByEntryType,
                clicksByDeviceMatch: shared.clicksByDeviceMatch,
                clicksByTimeMatch: shared.clicksByTimeMatch,
                clicksByUtmSource: shared.clicksByUtmSource,
                clicksByUtmMedium: shared.clicksByUtmMedium,
                clicksByUtmCampaign: shared.clicksByUtmCampaign,
                clicksByUtmTerm: shared.clicksByUtmTerm,
                clicksByUtmContent: shared.clicksByUtmContent,
                utmMatrix: shared.utmMatrix,
                clicksByLanguage: shared.clicksByLanguage,
                linksList,
                insights,
                meta,
            };

            writeCompressedRedisCache(cacheKey, computed, `overview:${userIdStr}`);
            return computed;
        });

        applyPrivateRevalidationHeaders(res);
        res.json(payload);
    } catch (error) {
        logger.error('[Analytics] Get Overview Analytics Error:', error);
        res.status(500).json({ message: 'Server Error' });
    }
};

/**
 * Export Account-Wide Analytics as a downloadable CSV (capped at 10,000 rows, CWE-1236 protected, zero PII).
 * GET /api/analytics/overview/export
 */
export const exportOverviewAnalyticsCsv = async (req, res) => {
    try {
        const userId = req.user._id;
        const now = new Date();
        const { retentionDate } = resolveRetentionPolicy(req, now);
        const { normalizedRange, startDate, endDate } = parseAnalyticsDateRange({
            range: req.query.range,
            from: req.query.from,
            to: req.query.to,
            retentionDate,
            now,
        });
        const excludeBots = req.query.excludeBots === 'true';

        const userUrls = await Url.find({ createdBy: userId })
            .sort({ createdAt: -1 })
            .limit(MAX_OVERVIEW_URLS)
            .select('_id shortId customAlias title')
            .lean();

        const isBoundedUrlList = userUrls.length < MAX_OVERVIEW_URLS;

        const headers = [
            'Timestamp',
            'Short ID',
            'Custom Alias',
            'Title',
            'Continent',
            'Country',
            'Region',
            'City',
            'Timezone',
            'Device',
            'Device Vendor',
            'Browser',
            'In-App Browser',
            'OS',
            'HTTP Protocol',
            'Language',
            'Channel',
            'Entry Type',
            'Referrer',
            'UTM Source',
            'UTM Medium',
            'UTM Campaign',
            'UTM Term',
            'UTM Content',
            'Match Type',
            'Time Match',
            'Is Bot',
            'Bot Category',
            'Privacy Restricted',
        ];

        let rows = [];
        if (userUrls.length > 0) {
            const urlIds = userUrls.map((u) => u._id);
            const urlMap = new Map(userUrls.map((u) => [String(u._id), u]));

            const conditions = buildOverviewMatchConditions({
                userId,
                urlIds,
                isBoundedUrlList,
                startDate,
                endDate,
                excludeBots,
            });

            const visits = await Analytics.find(conditions)
                .sort({ timestamp: -1 })
                .limit(CSV_EXPORT_MAX_ROWS)
                .select('urlId timestamp continent country region city timezone device deviceVendor browser inAppBrowser os httpProtocol language channel entryType referrer utmSource utmMedium utmCampaign utmTerm utmContent deviceMatchType timeMatchType isBot botCategory privacyRestricted')
                .lean();

            rows = visits.map((v) => {
                const urlMeta = urlMap.get(String(v.urlId));
                return [
                    safeCsvCell(v.timestamp ? new Date(v.timestamp).toISOString() : ''),
                    safeCsvCell(urlMeta?.shortId || ''),
                    safeCsvCell(urlMeta?.customAlias || ''),
                    safeCsvCell(urlMeta?.title || ''),
                    safeCsvCell(v.continent || ''),
                    safeCsvCell(v.country || 'Unknown'),
                    safeCsvCell(v.region || ''),
                    safeCsvCell(v.city || ''),
                    safeCsvCell(v.timezone || ''),
                    safeCsvCell(v.device || 'Desktop'),
                    safeCsvCell(v.deviceVendor || ''),
                    safeCsvCell(v.browser || 'Unknown'),
                    safeCsvCell(v.inAppBrowser || 'standalone'),
                    safeCsvCell(v.os || 'Unknown'),
                    safeCsvCell(v.httpProtocol || ''),
                    safeCsvCell(v.language || ''),
                    safeCsvCell(v.channel || 'direct'),
                    safeCsvCell(v.entryType || 'redirect'),
                    safeCsvCell(v.referrer || 'direct'),
                    safeCsvCell(v.utmSource || ''),
                    safeCsvCell(v.utmMedium || ''),
                    safeCsvCell(v.utmCampaign || ''),
                    safeCsvCell(v.utmTerm || ''),
                    safeCsvCell(v.utmContent || ''),
                    safeCsvCell(v.deviceMatchType || ''),
                    safeCsvCell(v.timeMatchType || ''),
                    safeCsvCell(Boolean(v.isBot)),
                    safeCsvCell(v.botCategory || ''),
                    safeCsvCell(Boolean(v.privacyRestricted)),
                ].join(',');
            });
        }

        const csvString = [headers.join(','), ...rows].join('\n');

        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Surrogate-Control', 'no-store');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="analytics_overview_${normalizedRange}.csv"`);
        res.status(200).send(csvString);
    } catch (error) {
        logger.error('[Analytics] Export Overview CSV Error:', error);
        res.status(500).json({ message: 'Failed to export overview analytics CSV' });
    }
};

/**
 * Enhanced Individual Link Analytics View (100% backward compatible with { url, analytics }).
 * GET /api/analytics/:shortId
 */
export const getUrlAnalytics = async (req, res) => {
    const { shortId } = req.params;

    try {
        // 1. Find the URL - Admins can view any link, regular users only their own
        const url = await findAuthorizedUrl(shortId, req);

        if (!url) {
            return res.status(404).json({ message: 'URL not found or unauthorized' });
        }

        // 2. Determine Retention Period based on Tier & optional date-range/bot filters
        const now = new Date();
        const { tier, retentionDays, retentionDate } = resolveRetentionPolicy(req, now);
        const parsedRange = parseAnalyticsDateRange({
            range: req.query.range,
            from: req.query.from,
            to: req.query.to,
            retentionDate,
            now,
        });
        const { normalizedRange, startDate, endDate, fromKey, toKey } = parsedRange;
        const retentionClamped = parsedRange.retentionClamped ||
            (normalizedRange === 'all' && retentionDays < ANALYTICS_MAX_TTL_DAYS);
        const excludeBots = req.query.excludeBots === 'true';

        // 3. Resolve user/client timezone for calendar date grouping
        const validTz = resolveValidTimezone(req);

        // 4. Check Redis cache — keyed by url._id + O(1) version counters + tier + tz + range + from/to + excludeBots
        const ownerIdStr = url.createdBy ? (url.createdBy._id || url.createdBy).toString() : 'anon';
        const [userVerRaw, urlVerRaw] = await Promise.all([
            ownerIdStr !== 'anon' ? redisGet(`ls:analytics:ver:${ownerIdStr}`).catch(() => null) : Promise.resolve(null),
            redisGet(`ls:analytics:urlver:${url._id}`).catch(() => null),
        ]);
        const userVer = userVerRaw ?? '0';
        const urlVer = urlVerRaw ?? '0';
        const cacheKey = `ls:analytics:${url._id}:v${userVer}:${urlVer}:${tier}:${encodeURIComponent(validTz)}:${normalizedRange}:${encodeURIComponent(fromKey)}:${encodeURIComponent(toKey)}:${excludeBots ? 'nobots' : 'all'}`;

        const cached = await readCompressedRedisCache(cacheKey, shortId);
        if (cached) {
            // Always return fresh URL object (click count etc may update), inject cached analytics
            applyPrivateRevalidationHeaders(res);
            return res.json({ url, analytics: cached, meta: cached.meta });
        }

        // Helper to build match stage dynamically
        const buildLinkMatch = (dateBounds = { startDate, endDate, exclusiveEnd: false }) => {
            const conditions = { urlId: url._id };
            if (dateBounds.startDate || dateBounds.endDate) {
                conditions.timestamp = {};
                if (dateBounds.startDate) conditions.timestamp.$gte = dateBounds.startDate;
                if (dateBounds.endDate) {
                    if (dateBounds.exclusiveEnd) conditions.timestamp.$lt = dateBounds.endDate;
                    else conditions.timestamp.$lte = dateBounds.endDate;
                }
            }
            if (excludeBots) {
                conditions.isBot = { $ne: true };
            }
            return { $match: conditions };
        };

        const prevWindow = computePreviousPeriodWindow({
            normalizedRange,
            startDate,
            endDate,
            retentionDate,
            fromKey,
            now,
        });

        const meta = {
            tier,
            retentionDays,
            retentionClamped,
            range: normalizedRange,
            tz: validTz,
            excludeBots,
            privacyMode: PRIVACY_MODE,
        };

        // 5. Aggregate Data — Single roundtrip $facet pipeline with singleflight coalescing (prevents Cache Stampede)
        const analyticsData = await coalesceInflight(inflightAnalytics, cacheKey, async () => {
            const buildLinkPipeline = (tz) => [
                buildLinkMatch(),
                {
                    $facet: {
                        ...buildSharedFacetStages(tz),
                        // Last 20 anonymized clicks — strictly ZERO raw IPs, visitorHash, or raw User-Agent
                        recentClicks: [
                            { $sort: { timestamp: -1 } },
                            { $limit: 20 },
                            {
                                $project: {
                                    _id: 0,
                                    timestamp: 1,
                                    continent: { $ifNull: ['$continent', null] },
                                    country: { $ifNull: ['$country', 'Unknown'] },
                                    region: { $ifNull: ['$region', null] },
                                    city: { $ifNull: ['$city', null] },
                                    device: { $ifNull: ['$device', 'Desktop'] },
                                    deviceVendor: { $ifNull: ['$deviceVendor', null] },
                                    os: { $ifNull: ['$os', 'Unknown'] },
                                    browser: { $ifNull: ['$browser', 'Unknown'] },
                                    inAppBrowser: { $ifNull: ['$inAppBrowser', 'standalone'] },
                                    httpProtocol: { $ifNull: ['$httpProtocol', null] },
                                    language: { $ifNull: ['$language', null] },
                                    channel: { $ifNull: ['$channel', 'direct'] },
                                    referrer: { $ifNull: ['$referrer', 'direct'] },
                                    entryType: { $ifNull: ['$entryType', 'redirect'] },
                                    deviceMatchType: { $ifNull: ['$deviceMatchType', null] },
                                    timeMatchType: { $ifNull: ['$timeMatchType', null] },
                                    isBot: { $ifNull: ['$isBot', false] },
                                    botCategory: { $ifNull: ['$botCategory', null] },
                                    privacyRestricted: { $ifNull: ['$privacyRestricted', false] },
                                },
                            },
                        ],
                    },
                },
            ];

            const prevPromise = prevWindow
                ? Analytics.aggregate([
                    buildLinkMatch({
                        startDate: prevWindow.startDate,
                        endDate: prevWindow.endDate,
                        exclusiveEnd: true,
                    }),
                    { $count: 'count' },
                ])
                : Promise.resolve(null);

            const [{ aggResult: aggregationResult, effectiveTz }, prevResult] = await Promise.all([
                runAnalyticsFacetWithTzFallback(buildLinkPipeline, validTz),
                prevPromise,
            ]);
            meta.tz = effectiveTz;

            const counts = aggregationResult?.summaryCounts?.[0] || {};
            const totalClicks = Number(counts.totalClicks) || 0;
            const humanClicks = Number(counts.humanClicks) || 0;
            const botClicks = Number(counts.botClicks) || 0;
            const privacyRestrictedClicks = Number(counts.privacyRestrictedClicks) || 0;
            const hashedClicks = Number(counts.hashedClicks) || 0;
            const uniqueVisitors = Number(aggregationResult?.uniqueVisitors?.[0]?.count) || 0;
            const previousPeriodClicks = prevWindow ? (Number(prevResult?.[0]?.count) || 0) : null;
            const growthPercent = computeGrowthPercent(totalClicks, previousPeriodClicks);

            const summary = {
                totalClicks,
                uniqueVisitors,
                hashedClicks,
                humanClicks,
                botClicks,
                privacyRestrictedClicks,
                previousPeriodClicks,
                growthPercent,
            };

            const shared = hydrateSharedBreakdowns(aggregationResult, totalClicks, botClicks);
            const insights = buildAnalyticsInsights({
                summary,
                ...shared,
                topLinks: null,
                zeroClickLinksCount: null,
                normalizedRange,
                retentionDays,
                startDate,
                endDate,
                now,
            });

            const computed = {
                summary,
                clicksByDate: shared.clicksByDate,
                clicksByHour: shared.clicksByHour,
                clicksByDayOfWeek: shared.clicksByDayOfWeek,
                activityMatrix: shared.activityMatrix,
                clicksByContinent: shared.clicksByContinent,
                clicksByLocation: shared.clicksByCountry,
                clicksByCountry: shared.clicksByCountry,
                clicksByRegion: shared.clicksByRegion,
                clicksByCity: shared.clicksByCity,
                clicksByTimezone: shared.clicksByTimezone,
                clicksByDevice: shared.clicksByDevice,
                clicksByDeviceVendor: shared.clicksByDeviceVendor,
                clicksByOS: shared.clicksByOS,
                clicksByBrowser: shared.clicksByBrowser,
                clicksByInAppBrowser: shared.clicksByInAppBrowser,
                clicksByProtocol: shared.clicksByProtocol,
                clicksByBotCategory: shared.clicksByBotCategory,
                clicksByDeviceMatch: shared.clicksByDeviceMatch,
                clicksByTimeMatch: shared.clicksByTimeMatch,
                clicksByReferrer: shared.clicksByReferrer,
                clicksByChannel: shared.clicksByChannel,
                clicksByEntryType: shared.clicksByEntryType,
                clicksByUtmSource: shared.clicksByUtmSource,
                clicksByUtmMedium: shared.clicksByUtmMedium,
                clicksByUtmCampaign: shared.clicksByUtmCampaign,
                clicksByUtmTerm: shared.clicksByUtmTerm,
                clicksByUtmContent: shared.clicksByUtmContent,
                utmMatrix: shared.utmMatrix,
                clicksByLanguage: shared.clicksByLanguage,
                recentClicks: aggregationResult?.recentClicks || [],
                insights,
                meta,
            };

            writeCompressedRedisCache(cacheKey, computed, shortId);
            return computed;
        });

        // Allow private browser ETag revalidation (304 Not Modified) while strictly forbidding proxy/CDN caching
        applyPrivateRevalidationHeaders(res);
        res.json({ url, analytics: analyticsData, meta: analyticsData.meta });
    } catch (error) {
        logger.error('[Analytics] Get Analytics Error:', error);
        res.status(500).json({ message: 'Server Error' });
    }
};

/**
 * Export link analytics visits as a downloadable CSV (capped at 10,000 rows, CWE-1236 protected, zero PII).
 * GET /api/analytics/:shortId/export
 */
export const exportUrlAnalyticsCsv = async (req, res) => {
    const { shortId } = req.params;

    try {
        const url = await findAuthorizedUrl(shortId, req);
        if (!url) {
            return res.status(404).json({ message: 'URL not found or unauthorized' });
        }

        const now = new Date();
        const { retentionDate } = resolveRetentionPolicy(req, now);
        const { normalizedRange, startDate, endDate } = parseAnalyticsDateRange({
            range: req.query.range,
            from: req.query.from,
            to: req.query.to,
            retentionDate,
            now,
        });
        const excludeBots = req.query.excludeBots === 'true';

        const conditions = { urlId: url._id };
        if (startDate || endDate) {
            conditions.timestamp = {};
            if (startDate) conditions.timestamp.$gte = startDate;
            if (endDate) conditions.timestamp.$lte = endDate;
        }
        if (excludeBots) {
            conditions.isBot = { $ne: true };
        }

        const visits = await Analytics.find(conditions)
            .sort({ timestamp: -1 })
            .limit(CSV_EXPORT_MAX_ROWS)
            .select('timestamp continent country region city timezone device deviceVendor browser inAppBrowser os httpProtocol language channel entryType referrer utmSource utmMedium utmCampaign utmTerm utmContent deviceMatchType timeMatchType isBot botCategory privacyRestricted')
            .lean();

        const headers = [
            'Timestamp',
            'Continent',
            'Country',
            'Region',
            'City',
            'Timezone',
            'Device',
            'Device Vendor',
            'Browser',
            'In-App Browser',
            'OS',
            'HTTP Protocol',
            'Language',
            'Channel',
            'Entry Type',
            'Referrer',
            'UTM Source',
            'UTM Medium',
            'UTM Campaign',
            'UTM Term',
            'UTM Content',
            'Match Type',
            'Time Match',
            'Is Bot',
            'Bot Category',
            'Privacy Restricted',
        ];
        const rows = visits.map((v) => [
            safeCsvCell(v.timestamp ? new Date(v.timestamp).toISOString() : ''),
            safeCsvCell(v.continent || ''),
            safeCsvCell(v.country || 'Unknown'),
            safeCsvCell(v.region || ''),
            safeCsvCell(v.city || ''),
            safeCsvCell(v.timezone || ''),
            safeCsvCell(v.device || 'Desktop'),
            safeCsvCell(v.deviceVendor || ''),
            safeCsvCell(v.browser || 'Unknown'),
            safeCsvCell(v.inAppBrowser || 'standalone'),
            safeCsvCell(v.os || 'Unknown'),
            safeCsvCell(v.httpProtocol || ''),
            safeCsvCell(v.language || ''),
            safeCsvCell(v.channel || 'direct'),
            safeCsvCell(v.entryType || 'redirect'),
            safeCsvCell(v.referrer || 'direct'),
            safeCsvCell(v.utmSource || ''),
            safeCsvCell(v.utmMedium || ''),
            safeCsvCell(v.utmCampaign || ''),
            safeCsvCell(v.utmTerm || ''),
            safeCsvCell(v.utmContent || ''),
            safeCsvCell(v.deviceMatchType || ''),
            safeCsvCell(v.timeMatchType || ''),
            safeCsvCell(Boolean(v.isBot)),
            safeCsvCell(v.botCategory || ''),
            safeCsvCell(Boolean(v.privacyRestricted)),
        ].join(','));

        const csvString = [headers.join(','), ...rows].join('\n');
        const safeShortId = String(url.customAlias || url.shortId || 'link').replace(/[^a-zA-Z0-9_-]/g, '');

        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Surrogate-Control', 'no-store');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="analytics_${safeShortId}_${normalizedRange}.csv"`);
        res.status(200).send(csvString);
    } catch (error) {
        logger.error('[Analytics] Export CSV Error:', error);
        res.status(500).json({ message: 'Failed to export analytics CSV' });
    }
};

/**
 * Invalidate cached analytics for a specific URL in O(1) using Redis version counters.
 * Also invalidates the owning user's account-wide overview cache (ls:analytics:ver:<ownerId>).
 */
export const invalidateAnalyticsCache = async (urlId, ownerId = null) => {
    try {
        await redisIncr(`ls:analytics:urlver:${urlId}`, 86400);

        let resolvedOwnerId = ownerId;
        if (!resolvedOwnerId && mongoose.connection?.readyState === 1 && mongoose.Types.ObjectId.isValid(urlId)) {
            const urlDoc = await Url.findById(urlId).select('createdBy').lean().catch(() => null);
            if (urlDoc?.createdBy) {
                resolvedOwnerId = urlDoc.createdBy;
            }
        }
        if (resolvedOwnerId) {
            await redisIncr(`ls:analytics:ver:${resolvedOwnerId}`, 86400);
        }
    } catch (err) {
        logger.error(`[Analytics] Failed to invalidate analytics cache for ${urlId}: ${err.message}`);
    }
};

/**
 * Invalidate all cached analytics (both individual links & account-wide overview)
 * for a specific user in O(1) using a single Redis version counter.
 */
export const invalidateUserAnalyticsCache = async (userId) => {
    try {
        await redisIncr(`ls:analytics:ver:${userId}`, 86400);
    } catch (err) {
        logger.error(`[Analytics] Failed to invalidate user cache: ${err.message}`);
    }
};
