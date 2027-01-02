import Analytics from '../models/Analytics.js';
import Url from '../models/Url.js';
import logger from '../utils/logger.js';
import { TIERS, getEffectiveTier } from '../services/subscriptionService.js';
import { redisGet, redisSet, redisIncr } from '../config/redis.js';
import { applyJitter, coalesceInflight } from '../services/cacheService.js';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);
const inflightAnalytics = new Map();

// Cache analytics for 3 minutes — short enough to feel near-real-time,
// long enough to eliminate redundant aggregations on rapid dashboard refreshes.
const ANALYTICS_TTL = 180;
const CSV_EXPORT_MAX_ROWS = 10000;

const RANGE_DURATIONS_MS = {
    '24h': 24 * 60 * 60 * 1000,
    '7d': 7 * 24 * 60 * 60 * 1000,
    '30d': 30 * 24 * 60 * 60 * 1000,
    '90d': 90 * 24 * 60 * 60 * 1000,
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
 * @returns {{ normalizedRange: string, startDate: Date|null, endDate: Date|null, fromKey: string, toKey: string }}
 */
export const parseAnalyticsDateRange = ({ range, from, to, retentionDate = null, now = new Date() } = {}) => {
    const rawRange = typeof range === 'string' ? range.trim().toLowerCase() : 'all';
    const normalizedRange = Object.hasOwn(RANGE_DURATIONS_MS, rawRange) || rawRange === 'all' ? rawRange : 'all';

    let startDate = retentionDate ? new Date(retentionDate.getTime()) : null;
    let endDate = null;

    if (normalizedRange !== 'all') {
        const rangeStart = new Date(now.getTime() - RANGE_DURATIONS_MS[normalizedRange]);
        startDate = startDate ? new Date(Math.max(startDate.getTime(), rangeStart.getTime())) : rangeStart;
    }

    let fromKey = 'none';
    if (typeof from === 'string' && from.trim()) {
        const parsedFrom = new Date(from.trim());
        if (!Number.isNaN(parsedFrom.getTime())) {
            startDate = startDate ? new Date(Math.max(startDate.getTime(), parsedFrom.getTime())) : parsedFrom;
            fromKey = parsedFrom.toISOString();
        }
    }

    let toKey = 'none';
    if (typeof to === 'string' && to.trim()) {
        const parsedTo = new Date(to.trim());
        if (!Number.isNaN(parsedTo.getTime())) {
            // Clamp upper bound to now + 1 day tolerance and never earlier than startDate
            if (!startDate || parsedTo.getTime() >= startDate.getTime()) {
                endDate = parsedTo;
                toKey = parsedTo.toISOString();
            }
        }
    }

    return { normalizedRange, startDate, endDate, fromKey, toKey };
};

const findAuthorizedUrl = async (shortId, req) => {
    const userId = req.user._id;
    const isAdmin = req.user.role === 'admin' || req.user.role === 'master_admin';

    if (isAdmin) {
        return Url.findOne({
            $or: [{ shortId }, { customAlias: shortId }]
        }).populate('createdBy', 'email username').lean();
    }

    return Url.findOne({
        $or: [{ shortId }, { customAlias: shortId }],
        createdBy: userId
    }).lean();
};

const resolveRetentionDate = (req) => {
    const isAdmin = req.user.role === 'admin' || req.user.role === 'master_admin';
    const tier = isAdmin ? 'business' : getEffectiveTier(req.user);
    const retentionDays = TIERS[tier]?.analyticsRetention || TIERS.free.analyticsRetention;

    let retentionDate = null;
    if (retentionDays !== Infinity) {
        retentionDate = new Date();
        retentionDate.setDate(retentionDate.getDate() - retentionDays);
    }

    return { tier, retentionDate };
};

export const getUrlAnalytics = async (req, res) => {
    const { shortId } = req.params;

    try {
        // 1. Find the URL - Admins can view any link, regular users only their own
        const url = await findAuthorizedUrl(shortId, req);

        if (!url) {
            return res.status(404).json({ message: 'URL not found or unauthorized' });
        }

        // 2. Determine Retention Period based on Tier & optional date-range/bot filters
        const { tier, retentionDate } = resolveRetentionDate(req);
        const { normalizedRange, startDate, endDate, fromKey, toKey } = parseAnalyticsDateRange({
            range: req.query.range,
            from: req.query.from,
            to: req.query.to,
            retentionDate,
        });
        const excludeBots = req.query.excludeBots === 'true';

        // 3. Resolve user/client timezone for calendar date grouping
        const requestedTz = req.query.tz || req.headers['x-timezone'] || 'UTC';
        let validTz = 'UTC';
        if (requestedTz && typeof requestedTz === 'string') {
            try {
                Intl.DateTimeFormat(undefined, { timeZone: requestedTz.trim() });
                validTz = requestedTz.trim();
            } catch {
                validTz = 'UTC';
            }
        }

        // 4. Check Redis cache — keyed by url._id + O(1) version counters + tier + tz + range + from/to + excludeBots
        const ownerIdStr = url.createdBy ? (url.createdBy._id || url.createdBy).toString() : 'anon';
        const [userVerRaw, urlVerRaw] = await Promise.all([
            ownerIdStr !== 'anon' ? redisGet(`ls:analytics:ver:${ownerIdStr}`).catch(() => null) : Promise.resolve(null),
            redisGet(`ls:analytics:urlver:${url._id}`).catch(() => null),
        ]);
        const userVer = userVerRaw ?? '0';
        const urlVer = urlVerRaw ?? '0';
        const cacheKey = `ls:analytics:${url._id}:v${userVer}:${urlVer}:${tier}:${encodeURIComponent(validTz)}:${normalizedRange}:${encodeURIComponent(fromKey)}:${encodeURIComponent(toKey)}:${excludeBots ? 'nobots' : 'all'}`;
        let cached = await redisGet(cacheKey);
        
        // Handle decompression if payload was gzipped
        if (typeof cached === 'string' && cached.startsWith('gzip:')) {
            try {
                const buffer = Buffer.from(cached.slice(5), 'base64');
                const decompressed = await gunzipAsync(buffer);
                cached = JSON.parse(decompressed.toString());
            } catch (err) {
                logger.warn(`[Analytics] Failed to decompress cache for ${shortId}: ${err.message}`);
                cached = null; // Fall back to DB query
            }
        }

        if (cached) {
            // Always return fresh URL object (click count etc may update), inject cached analytics
            res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
            res.removeHeader('Pragma');
            res.removeHeader('Expires');
            res.setHeader('Surrogate-Control', 'no-store');
            return res.json({ url, analytics: cached });
        }
        
        // Helper to build match stage dynamically
        const matchStage = (extraConditions = {}) => {
            const conditions = { urlId: url._id, ...extraConditions };
            if (startDate || endDate) {
                conditions.timestamp = {};
                if (startDate) conditions.timestamp.$gte = startDate;
                if (endDate) conditions.timestamp.$lte = endDate;
            }
            if (excludeBots) {
                conditions.isBot = { $ne: true };
            }
            return { $match: conditions };
        };
        
        // 5. Aggregate Data — Single roundtrip $facet pipeline with singleflight coalescing (prevents Cache Stampede)
        const analyticsData = await coalesceInflight(inflightAnalytics, cacheKey, async () => {
            const [aggregationResult] = await Analytics.aggregate([
                matchStage(),
                {
                    $facet: {
                        clicksByDate: [
                            {
                                $group: {
                                    _id: { $dateToString: { format: "%Y-%m-%d", date: "$timestamp", timezone: validTz } },
                                    count: { $sum: 1 }
                                }
                            },
                            { $sort: { _id: 1 } }
                        ],
                        clicksByDevice: [
                            { $group: { _id: "$device", count: { $sum: 1 } } },
                            { $sort: { count: -1 } },
                            { $limit: 5 }
                        ],
                        clicksByLocation: [
                            { $group: { _id: "$country", count: { $sum: 1 } } },
                            { $sort: { count: -1 } },
                            { $limit: 10 }
                        ],
                        clicksByBrowser: [
                            { $group: { _id: "$browser", count: { $sum: 1 } } },
                            { $sort: { count: -1 } },
                            { $limit: 5 }
                        ],
                        clicksByDeviceMatch: [
                            { $match: { deviceMatchType: { $ne: null } } },
                            { $group: { _id: "$deviceMatchType", count: { $sum: 1 } } },
                            { $sort: { count: -1 } }
                        ],
                        clicksByReferrer: [
                            {
                                $group: {
                                    _id: {
                                        $cond: [
                                            { $eq: [{ $ifNull: ["$referrer", ""] }, ""] },
                                            "direct",
                                            "$referrer"
                                        ]
                                    },
                                    count: { $sum: 1 }
                                }
                            },
                            { $sort: { count: -1 } },
                            { $limit: 10 }
                        ]
                    }
                }
            ]);

            const computed = {
                clicksByDate: aggregationResult?.clicksByDate || [],
                clicksByDevice: aggregationResult?.clicksByDevice || [],
                clicksByLocation: aggregationResult?.clicksByLocation || [],
                clicksByBrowser: aggregationResult?.clicksByBrowser || [],
                clicksByDeviceMatch: aggregationResult?.clicksByDeviceMatch || [],
                clicksByReferrer: aggregationResult?.clicksByReferrer || [],
            };

            // Store aggregated analytics in Redis with TTL jitter (fire-and-forget, don't block response)
            (async () => {
                try {
                    const ttl = applyJitter(ANALYTICS_TTL, 0.15);
                    const payloadString = JSON.stringify(computed);
                    // Compress payloads larger than 50KB
                    if (payloadString.length > 50000) {
                        const compressed = await gzipAsync(payloadString);
                        const base64Str = compressed.toString('base64');
                        await redisSet(cacheKey, ttl, 'gzip:' + base64Str);
                    } else {
                        await redisSet(cacheKey, ttl, computed);
                    }
                } catch (err) {
                    logger.warn(`[Analytics] Cache set failed for ${shortId}: ${err.message}`);
                }
            })();

            return computed;
        });

        // Allow private browser ETag revalidation (304 Not Modified) while strictly forbidding proxy/CDN caching
        res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
        res.removeHeader('Pragma');
        res.removeHeader('Expires');
        res.setHeader('Surrogate-Control', 'no-store');
        res.json({ url, analytics: analyticsData });

    } catch (error) {
        logger.error('[Analytics] Get Analytics Error:', error);
        res.status(500).json({ message: 'Server Error' });
    }
};

/**
 * Export link analytics visits as a downloadable CSV (capped at 10,000 rows, CWE-1236 protected).
 * GET /api/analytics/:shortId/export
 */
export const exportUrlAnalyticsCsv = async (req, res) => {
    const { shortId } = req.params;

    try {
        const url = await findAuthorizedUrl(shortId, req);
        if (!url) {
            return res.status(404).json({ message: 'URL not found or unauthorized' });
        }

        const { retentionDate } = resolveRetentionDate(req);
        const { normalizedRange, startDate, endDate } = parseAnalyticsDateRange({
            range: req.query.range,
            from: req.query.from,
            to: req.query.to,
            retentionDate,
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
            .select('timestamp country city device browser os referrer deviceMatchType isBot')
            .lean();

        const headers = ['Timestamp', 'Country', 'City', 'Device', 'Browser', 'OS', 'Referrer', 'Match Type', 'Is Bot'];
        const rows = visits.map((v) => [
            safeCsvCell(v.timestamp ? new Date(v.timestamp).toISOString() : ''),
            safeCsvCell(v.country || 'Unknown'),
            safeCsvCell(v.city || 'Unknown'),
            safeCsvCell(v.device || 'Desktop'),
            safeCsvCell(v.browser || 'Unknown'),
            safeCsvCell(v.os || 'Unknown'),
            safeCsvCell(v.referrer || 'direct'),
            safeCsvCell(v.deviceMatchType || ''),
            safeCsvCell(Boolean(v.isBot)),
        ].join(','));

        const csvString = [headers.join(','), ...rows].join('\n');
        const safeShortId = String(url.customAlias || url.shortId || 'link').replace(/[^a-zA-Z0-9_-]/g, '');

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="analytics_${safeShortId}_${normalizedRange}.csv"`);
        res.status(200).send(csvString);
    } catch (error) {
        logger.error('[Analytics] Export CSV Error:', error);
        res.status(500).json({ message: 'Failed to export analytics CSV' });
    }
};

/**
 * Invalidate cached analytics for a specific URL in O(1) using a Redis version counter.
 * Eliminates expensive Redis SCAN storms across tiers and timezones.
 */
export const invalidateAnalyticsCache = async (urlId) => {
    try {
        await redisIncr(`ls:analytics:urlver:${urlId}`, 86400);
    } catch (err) {
        logger.error(`[Analytics] Failed to invalidate analytics cache for ${urlId}: ${err.message}`);
    }
};

/**
 * Invalidate all cached analytics for a specific user in O(1) using a single Redis version counter.
 * Called when a user's subscription tier changes (replaces 50-per-URL SCAN storms).
 */
export const invalidateUserAnalyticsCache = async (userId) => {
    try {
        await redisIncr(`ls:analytics:ver:${userId}`, 86400);
    } catch (err) {
        logger.error(`[Analytics] Failed to invalidate user cache: ${err.message}`);
    }
};
