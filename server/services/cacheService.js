import { LRUCache } from 'lru-cache';
import logger from '../utils/logger.js';
import { redisGet, redisSet, redisDel, redisUnlink, getRedisClient, redisScanAll } from '../config/redis.js';

/**
 * In-memory fallback caches for single-pod / development mode.
 * Falls back gracefully when Upstash Redis is not configured.
 */
const fallbackUrlCache = new LRUCache({
    max: 10000,              // Maximum 10,000 URLs in cache
    ttl: 1000 * 60 * 10,     // 10 minute TTL (auto-expire)
    updateAgeOnGet: true,    // Reset TTL when accessed
});

const fallbackSubCache = new LRUCache({
    max: 5000,                       // Max 5,000 users
    ttl: 1000 * 60 * 60 * 24,        // 24 hour TTL (daily renewal)
    updateAgeOnGet: false,           // Don't extend
});

// Cache statistics for monitoring
let stats = {
    hits: 0,
    misses: 0,
};

/**
 * Apply randomized TTL jitter (±jitterFactor) to prevent Cache Avalanche
 * (synchronized mass key expirations spiking MongoDB).
 *
 * @param {number} baseTtlSeconds - Base TTL in seconds
 * @param {number} [jitterFactor=0.15] - Variance ratio (0.15 = ±15%)
 * @returns {number} Jittered TTL in seconds (>= 1)
 */
export const applyJitter = (baseTtlSeconds, jitterFactor = 0.15) => {
    const base = Number(baseTtlSeconds);
    if (!Number.isFinite(base) || base <= 1) return 1;
    const variance = base * jitterFactor;
    const delta = Math.floor(Math.random() * (variance * 2 + 1)) - variance;
    return Math.max(1, Math.floor(base + delta));
};

/**
 * Singleflight / Inflight Promise Coalescing guard.
 * Deduplicates concurrent cache-miss DB queries for the exact same key within a Node process
 * so a burst of requests on an expired key shares ONE database query (prevents Cache Stampede).
 *
 * @template T
 * @param {Map<string, Promise<T>>} inflightMap - Scoped Map tracking active promises
 * @param {string} key - Deduplication key
 * @param {() => Promise<T>} factory - Async DB/computation loader
 * @param {number} [maxSize=10000] - Safety cap to prevent unbounded memory growth
 * @returns {Promise<T>}
 */
export const coalesceInflight = (inflightMap, key, factory, maxSize = 10000) => {
    const existing = inflightMap.get(key);
    if (existing) return existing;

    const promise = Promise.resolve()
        .then(factory)
        .finally(() => {
            inflightMap.delete(key);
        });

    if (inflightMap.size < maxSize) {
        inflightMap.set(key, promise);
    }
    return promise;
};

/**
 * Store a short-lived negative cache sentinel (`{ __notFound: true }`) for a non-existent
 * short URL to prevent Cache Penetration (repeated 404 lookups hitting MongoDB).
 *
 * @param {string} shortId - The non-existent short URL identifier
 * @param {number} [ttlSeconds=60] - Short TTL in seconds
 */
export const setNegativeCache = async (shortId, ttlSeconds = 60) => {
    const ttl = applyJitter(ttlSeconds, 0.15);
    const sentinel = { __notFound: true };
    fallbackUrlCache.set(shortId, sentinel, { ttl: ttl * 1000 });

    const redis = getRedisClient();
    if (!redis) return;

    try {
        await redisSet(`ls:url:${shortId}`, ttl, sentinel);
    } catch (err) {
        logger.warn(`[Cache] Redis negative cache set failed: ${err.message}`);
    }
};

/**
 * Get a URL from cache.
 * Falls back to in-memory cache if Redis is down.
 * 
 * @param {string} shortId - The short URL identifier
 * @returns {Promise<object|null>} - Cached URL object or null
 */
export const getFromCache = async (shortId) => {
    const redis = getRedisClient();
    if (!redis) {
        const cached = fallbackUrlCache.get(shortId);
        if (cached) {
            stats.hits++;
            return cached;
        }
        stats.misses++;
        return null;
    }

    try {
        const cached = await redisGet(`ls:url:${shortId}`);
        if (cached) {
            stats.hits++;
            return cached;
        }
        stats.misses++;
        return null;
    } catch (err) {
        logger.warn(`[Cache] Redis get failed, using fallback: ${err.message}`);
        const cached = fallbackUrlCache.get(shortId);
        if (cached) stats.hits++;
        else stats.misses++;
        return cached || null;
    }
};

/**
 * Store a URL in cache.
 * Sets 10 minute TTL in Redis or in-memory fallback.
 * 
 * @param {string} shortId - The short URL identifier
 * @param {object} urlData - URL data to cache
 */
export const setInCache = async (shortId, urlData) => {
    const payload = {
        shortId: urlData.shortId || shortId,
        originalUrl: urlData.originalUrl,
        isActive: urlData.isActive,
        _id: urlData._id,
        ownerId: urlData.ownerId || urlData.createdBy || null,
        ownerBanned: urlData.ownerBanned,
        disableLinksOnBan: urlData.disableLinksOnBan,
        deviceRedirects: urlData.deviceRedirects || null,
        expiresAt: urlData.expiresAt || null,
        isPasswordProtected: urlData.isPasswordProtected || false,
        title: urlData.title || null,
        activeStartTime: urlData.activeStartTime || null,
        timeRedirects: urlData.timeRedirects || null,
        safetyStatus: urlData.safetyStatus || 'unchecked',
        safetyDetails: urlData.safetyDetails || null,
        customAlias: urlData.customAlias || null,
    };

    const redis = getRedisClient();
    if (!redis) {
        fallbackUrlCache.set(shortId, payload);
        return;
    }

    try {
        // Cache for ~10 minutes (600s ± 15% jitter to prevent synchronized Cache Avalanche)
        const persisted = await redisSet(`ls:url:${shortId}`, applyJitter(600), payload);
        if (!persisted) {
            fallbackUrlCache.set(shortId, payload);
        }
    } catch (err) {
        logger.warn(`[Cache] Redis set failed: ${err.message}`);
        fallbackUrlCache.set(shortId, payload);
    }
};

/**
 * Remove a URL from cache.
 * 
 * @param {string} shortId - The short URL identifier
 */
export const invalidateCache = async (shortId) => {
    fallbackUrlCache.delete(shortId);
    const redis = getRedisClient();
    if (!redis) return;

    try {
        await redisDel(`ls:url:${shortId}`);
    } catch (err) {
        logger.warn(`[Cache] Redis invalidate failed: ${err.message}`);
    }
};

/**
 * Invalidate multiple URLs from cache (for batch operations).
 * 
 * @param {string[]} shortIds - Array of short URL identifiers
 * @returns {Promise<number>} - Number of entries invalidated
 */
export const invalidateMultiple = async (shortIds) => {
    let count = 0;
    
    // Invalidate fallbacks
    for (const shortId of shortIds) {
        if (fallbackUrlCache.has(shortId)) {
            fallbackUrlCache.delete(shortId);
            count++;
        }
    }

    const redis = getRedisClient();
    if (!redis || shortIds.length === 0) {
        return count;
    }

    try {
        const keys = shortIds.map(id => `ls:url:${id}`);
        await redisUnlink(...keys);
        logger.info(`[Cache] Invalidated ${shortIds.length} keys in Redis`);
        return shortIds.length;
    } catch (err) {
        logger.warn(`[Cache] Redis batch invalidate failed: ${err.message}`);
        return count;
    }
};

/**
 * Clear entire cache (useful for admin operations).
 */
export const clearCache = async () => {
    fallbackUrlCache.clear();
    fallbackSubCache.clear();
    stats = { hits: 0, misses: 0 };

    const redis = getRedisClient();
    if (!redis) {
        logger.info('In-memory cache cleared');
        return;
    }

    try {
        const [urlKeys, subKeys] = await Promise.all([
            redisScanAll('ls:url:*', 100),
            redisScanAll('ls:sub:*', 100),
        ]);
        const allKeys = [...urlKeys, ...subKeys];
        const deletedCount = allKeys.length > 0 ? await redisUnlink(...allKeys) : 0;

        logger.info(`[Cache] Cleared ${deletedCount} Redis cache keys`);
    } catch (err) {
        logger.warn(`[Cache] Redis clear failed: ${err.message}`);
    }
};

/**
 * Get cache statistics.
 * 
 * @returns {object} - Cache stats { hits, misses, hitRate, size }
 */
export const getCacheStats = () => {
    const total = stats.hits + stats.misses;
    return {
        hits: stats.hits,
        misses: stats.misses,
        hitRate: total > 0 ? ((stats.hits / total) * 100).toFixed(2) + '%' : '0%',
        size: fallbackUrlCache.size,
        maxSize: fallbackUrlCache.max,
        subscriptionCacheSize: fallbackSubCache.size,
    };
};

// ============= Subscription Cache Functions =============

/**
 * Get cached subscription data for a user.
 * 
 * @param {string} userId - User ID
 * @returns {Promise<object|null>} - Cached subscription data or null
 */
export const getSubscriptionCache = async (userId) => {
    const idStr = String(userId);
    const redis = getRedisClient();
    if (!redis) {
        return fallbackSubCache.get(idStr) || null;
    }

    try {
        return await redisGet(`ls:sub:${idStr}`);
    } catch (err) {
        logger.warn(`[Cache] Redis subscription get failed: ${err.message}`);
        return fallbackSubCache.get(idStr) || null;
    }
};

/**
 * Cache subscription data for a user (24h TTL).
 * 
 * @param {string} userId - User ID
 * @param {object} subData - Subscription and role data
 */
export const setSubscriptionCache = async (userId, subData) => {
    const idStr = String(userId);
    const payload = {
        subscription: subData.subscription || null,
        role: subData.role || 'user',
    };

    const redis = getRedisClient();
    if (!redis) {
        fallbackSubCache.set(idStr, payload);
        return;
    }

    try {
        // Cache for ~24 hours (86400s ± 10% jitter)
        const persisted = await redisSet(`ls:sub:${idStr}`, applyJitter(86400, 0.1), payload);
        if (!persisted) {
            fallbackSubCache.set(idStr, payload);
        }
    } catch (err) {
        logger.warn(`[Cache] Redis subscription set failed: ${err.message}`);
        fallbackSubCache.set(idStr, payload);
    }
};

/**
 * Invalidate subscription cache (call on subscription change).
 * 
 * @param {string} userId - User ID
 */
export const invalidateSubscriptionCache = async (userId) => {
    const idStr = String(userId);
    fallbackSubCache.delete(idStr);
    const redis = getRedisClient();
    if (!redis) return;

    try {
        await redisDel(`ls:sub:${idStr}`);
    } catch (err) {
        logger.warn(`[Cache] Redis subscription invalidate failed: ${err.message}`);
    }
};

/**
 * Unified user cache invalidation helper covering auth, subscription, usage,
 * bio profile, and optional tester override keys across memory and Redis.
 *
 * @param {string|object} userId - User ID (ObjectId or string)
 * @param {{ username?: string, previousUsername?: string, email?: string }} [options]
 */
export const invalidateUserCaches = async (userId, options = {}) => {
    if (!userId) return;
    const idStr = String(userId);
    fallbackSubCache.delete(idStr);

    const redis = getRedisClient();
    if (!redis) return;

    const keys = [
        `ls:user:${idStr}`,
        `ls:sub:${idStr}`,
        `ls:usage:${idStr}`,
        `ls:usage_incr:${idStr}`,
    ];

    if (options.username) {
        keys.push(`ls:bio:${String(options.username).toLowerCase().trim()}`);
    }
    if (options.previousUsername) {
        keys.push(`ls:bio:${String(options.previousUsername).toLowerCase().trim()}`);
    }
    if (options.email) {
        const normalizedEmail = String(options.email).toLowerCase().trim();
        if (normalizedEmail) {
            keys.push(`ls:tester:${normalizedEmail}`, `ls:tester:mock_sub:${normalizedEmail}`);
        }
    }

    try {
        await redisUnlink(...keys);
    } catch (err) {
        logger.warn(`[Cache] Redis user cache invalidation failed for ${idStr}: ${err.message}`);
    }
};

export default {
    get: getFromCache,
    set: setInCache,
    setNegative: setNegativeCache,
    applyJitter,
    coalesceInflight,
    invalidate: invalidateCache,
    invalidateMultiple,
    clear: clearCache,
    stats: getCacheStats,
    getSubscription: getSubscriptionCache,
    setSubscription: setSubscriptionCache,
    invalidateSubscription: invalidateSubscriptionCache,
    invalidateUserCaches,
};
