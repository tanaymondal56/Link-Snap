import Analytics from '../models/Analytics.js';
import { UAParser } from 'ua-parser-js';
import { getUserIP } from '../middleware/strictProxyGate.js';
import { getRedisClient } from '../config/redis.js';
import { isBotRequest } from '../utils/botDetector.js';
import logger from '../utils/logger.js';

/**
 * Extract and sanitize only the hostname from a Referer header (never query strings/paths/tokens).
 * Returns 'direct' when missing, invalid, or non-HTTP(S).
 *
 * @param {string|undefined|null} rawReferer
 * @returns {string}
 */
export const extractReferrerHost = (rawReferer) => {
    if (!rawReferer || typeof rawReferer !== 'string') return 'direct';
    const trimmed = rawReferer.trim();
    if (!trimmed) return 'direct';
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return 'direct';
        }
        const host = parsed.hostname
            .toLowerCase()
            .replace(/^www\./, '')
            .replace(/[^a-z0-9.-]/g, '')
            .slice(0, 120);
        return host || 'direct';
    } catch {
        return 'direct';
    }
};

// Buffer configuration
const BATCH_SIZE = 100;
const FLUSH_INTERVAL = 5000; // 5 seconds
const MAX_REDIS_QUEUE_LEN = 50000;
const REDIS_QUEUE_TTL_SEC = 24 * 60 * 60; // 24h safety TTL
const MAX_MEMORY_BUFFER = 10000;

const PERMANENT_MONGO_CODES = new Set([2, 14, 121, 11000, 11001, 16755]);
const PERMANENT_ERROR_NAMES = new Set(['ValidationError', 'CastError', 'StrictModeError']);

let isFlushing = false;
let analyticsBuffer = []; // Fallback for single-pod mode
let flushTimer = null;

const REDIS_QUEUE_KEY = 'ls:analytics:queue';

/**
 * Filter a failed insertMany batch down to only transiently failed items.
 * Never re-queues already-inserted documents or permanent validation/duplicate poison pills.
 */
const extractRetryableItems = (items, dbError) => {
    if (!Array.isArray(items) || items.length === 0) return [];

    if (Array.isArray(dbError?.writeErrors) && dbError.writeErrors.length > 0) {
        const retryable = [];
        for (const we of dbError.writeErrors) {
            if (PERMANENT_MONGO_CODES.has(we.code)) continue;
            if (typeof we.index === 'number' && we.index >= 0 && we.index < items.length) {
                retryable.push(items[we.index]);
            }
        }
        return retryable;
    }

    if (PERMANENT_ERROR_NAMES.has(dbError?.name) || PERMANENT_MONGO_CODES.has(dbError?.code)) {
        return [];
    }

    // Transient network/server failure affecting the entire batch
    return items;
};

const flushBuffer = async () => {
    if (isFlushing) return;
    isFlushing = true;

    const redis = getRedisClient();

    try {
        if (redis) {
            let drainedBatches = 0;
            const MAX_DRAIN_BATCHES = 10; // Drain up to 1,000 items per flush tick

            while (drainedBatches < MAX_DRAIN_BATCHES) {
                const items = await redis.lpop(REDIS_QUEUE_KEY, BATCH_SIZE);
                if (!items || items.length === 0) break;

                const bufferToInsert = [];
                const serializedItems = [];
                for (const item of items) {
                    try {
                        const parsed = typeof item === 'string' ? JSON.parse(item) : item;
                        if (parsed && typeof parsed === 'object') {
                            bufferToInsert.push(parsed);
                            serializedItems.push(typeof item === 'string' ? item : JSON.stringify(parsed));
                        }
                    } catch (e) {
                        logger.error(`[Analytics] Failed to parse queued item: ${e.message}`);
                    }
                }

                if (bufferToInsert.length > 0) {
                    try {
                        await Analytics.insertMany(bufferToInsert, { ordered: false });
                    } catch (dbError) {
                        const retryableRaw = extractRetryableItems(serializedItems, dbError);
                        const dropped = serializedItems.length - retryableRaw.length;
                        logger.error(
                            `[Analytics] DB insert failed (${dbError.message}). Re-queuing ${retryableRaw.length} transient item(s), dropping/already-inserted ${dropped}.`
                        );
                        if (retryableRaw.length > 0) {
                            const restorePipe = redis.pipeline();
                            restorePipe.lpush(REDIS_QUEUE_KEY, ...retryableRaw);
                            restorePipe.ltrim(REDIS_QUEUE_KEY, -MAX_REDIS_QUEUE_LEN, -1);
                            restorePipe.expire(REDIS_QUEUE_KEY, REDIS_QUEUE_TTL_SEC);
                            await restorePipe.exec();
                            break;
                        }
                    }
                }
                drainedBatches++;
            }
        } else {
            if (analyticsBuffer.length > 0) {
                const bufferToInsert = [...analyticsBuffer];
                analyticsBuffer = []; // Clear local buffer immediately
                
                try {
                    await Analytics.insertMany(bufferToInsert, { ordered: false });
                } catch (dbError) {
                    const retryable = extractRetryableItems(bufferToInsert, dbError);
                    const dropped = bufferToInsert.length - retryable.length;
                    logger.error(
                        `[Analytics] DB insert failed (${dbError.message}). Restoring ${retryable.length} transient item(s) to memory, dropping/already-inserted ${dropped}.`
                    );
                    if (retryable.length > 0) {
                        analyticsBuffer.unshift(...retryable);
                        if (analyticsBuffer.length > MAX_MEMORY_BUFFER) {
                            analyticsBuffer.length = MAX_MEMORY_BUFFER;
                        }
                    }
                }
            }
        }
    } catch (error) {
        logger.error(`[Analytics] Flush Error: ${error.message}`);
    } finally {
        isFlushing = false;
    }
};

// Start the flush timer (unref to prevent event loop blocking)
const startFlushTimer = () => {
    if (!flushTimer) {
        flushTimer = setInterval(flushBuffer, FLUSH_INTERVAL).unref();
    }
};

startFlushTimer();

const uaCache = new Map();
const MAX_UA_CACHE = 1000;

const parseUserAgent = (ua) => {
    if (!ua) return { browser: 'Unknown', os: 'Unknown', device: 'Desktop' };
    const cached = uaCache.get(ua);
    if (cached) return cached;

    const parser = new UAParser(ua);
    const browser = parser.getBrowser();
    const os = parser.getOS();
    const device = parser.getDevice();

    const parsed = {
        browser: browser.name || 'Unknown',
        os: os.name || 'Unknown',
        device: device.type ? (device.type.charAt(0).toUpperCase() + device.type.slice(1)) : 'Desktop',
    };

    if (uaCache.size >= MAX_UA_CACHE) {
        const firstKey = uaCache.keys().next().value;
        uaCache.delete(firstKey);
    }
    uaCache.set(ua, parsed);
    return parsed;
};

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

export const trackVisit = async (urlId, req, extras = {}) => {
    try {
        // Security: Truncate to prevent ReDoS
        const rawUA = req.headers['user-agent'] || '';
        const userAgent = rawUA.substring(0, 500);
        
        const { browser, os, device } = parseUserAgent(userAgent);

        // Get real user IP using proxy-aware extraction, then anonymize (GDPR)
        const rawIp = getUserIP(req);
        // Mask the last octet for IPv4 or last 80 bits for IPv6 (GDPR/privacy)
        const ip = rawIp.includes(':') 
          ? rawIp.replace(/(:[0-9a-fA-F]{0,4}){3}$/, ':0:0:0')  // IPv6 anonymize
          : rawIp.replace(/\.\d+$/, '.0');                        // IPv4 anonymize

        // GeoIP lookup - prefer Cloudflare CF-IPCountry header for 0ms CPU lookup
        const cfCountry = req.headers['cf-ipcountry'];
        const cfCity = req.headers['cf-ipcity'];
        
        let resolvedCountry = 'Unknown';
        if (cfCountry && cfCountry !== 'XX') {
            try {
                resolvedCountry = regionNames.of(cfCountry.toUpperCase()) || cfCountry.toUpperCase();
            } catch {
                resolvedCountry = cfCountry.toUpperCase();
            }
        }

        const rawReferer = typeof req.get === 'function'
            ? req.get('referer')
            : (req.headers?.referer || req.headers?.referrer);
        const referrer = extractReferrerHost(rawReferer);
        const isBot = typeof extras.isBot === 'boolean' ? extras.isBot : isBotRequest(req);

        const analyticsData = {
            urlId,
            ip,
            userAgent: userAgent, // Use truncated version (max 500 chars)
            browser,
            os,
            device,
            country: resolvedCountry,
            city: cfCity || 'Unknown',
            deviceMatchType: extras.deviceMatchType || null,
            referrer,
            isBot,
        };

        const redis = getRedisClient();
        
        if (redis) {
            // Push to Redis queue with bounded length (LTRIM) and 24h safety TTL in 1 pipeline roundtrip
            const pipe = redis.pipeline();
            pipe.rpush(REDIS_QUEUE_KEY, JSON.stringify(analyticsData));
            pipe.ltrim(REDIS_QUEUE_KEY, -MAX_REDIS_QUEUE_LEN, -1);
            pipe.expire(REDIS_QUEUE_KEY, REDIS_QUEUE_TTL_SEC);
            const pipeRes = await pipe.exec();
            const first = Array.isArray(pipeRes) ? pipeRes[0] : null;
            const length = Number(Array.isArray(first) ? first[1] : first) || 0;
            if (length >= BATCH_SIZE && !isFlushing) {
                flushBuffer().catch((err) => logger.error(`[Analytics] Triggered flush error: ${err.message}`));
            }
        } else {
            // Fallback to memory with emergency OOM cap (max 10,000 items)
            if (analyticsBuffer.length < MAX_MEMORY_BUFFER) {
                analyticsBuffer.push(analyticsData);
            }
            if (analyticsBuffer.length >= BATCH_SIZE && !isFlushing) {
                flushBuffer().catch((err) => logger.error(`[Analytics] Triggered memory flush error: ${err.message}`));
            }
        }

    } catch (error) {
        logger.error(`[Analytics] Tracking Error: ${error.message}`);
    }
};

/**
 * Flush all pending analytics records to DB and stop the timer.
 * Call this during graceful shutdown to prevent data loss.
 */
export const flushAnalyticsAndStop = async () => {
    if (flushTimer) {
        clearInterval(flushTimer);
        flushTimer = null;
    }
    await flushBuffer();
};
