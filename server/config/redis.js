import Redis from 'ioredis';
import { Redis as UpstashRedis } from '@upstash/redis';
import logger from '../utils/logger.js';

let redisClient = null;
let redisDriver = null;

let connectionPromise = null;

/**
 * Redact embedded username/password credentials from a Redis URL before logging.
 */
export const maskRedisUrl = (rawUrl) => {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    try {
        const parsed = new URL(rawUrl);
        if (parsed.username || parsed.password) {
            parsed.username = parsed.username ? '***' : '';
            parsed.password = parsed.password ? '***' : '';
        }
        return parsed.toString();
    } catch {
        return rawUrl.replace(/(\/\/)([^/@]+)@/, '$1***@');
    }
};

export const isRedisConfigured = () => Boolean(
    redisClient ||
    process.env.REDIS_URL ||
    process.env.REDIS_HOST ||
    (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN)
);

export const connectRedis = async () => {
    if (redisClient) return redisClient;
    if (connectionPromise) return connectionPromise;

    connectionPromise = (async () => {
        // 1. Prefer Local or explicit TCP Redis first
        const tcpUrl = process.env.REDIS_URL || `redis://${process.env.REDIS_HOST || '127.0.0.1'}:${process.env.REDIS_PORT || 6379}`;
        const safeTcpUrl = maskRedisUrl(tcpUrl);

        try {
            logger.info(`[Redis] Attempting TCP connection to ${safeTcpUrl}...`);
            const client = new Redis(tcpUrl, {
                // ioredis v6 defaults to RESP3 (HELLO 3). If your proxy doesn't support it, uncomment the line below.
                // protocol: 2,
                connectTimeout: 3000, // Fail fast on unreachable OCI/firewall drops during probe
                enableReadyCheck: true,
                maxRetriesPerRequest: 1, // Only retry once during probing
                retryStrategy: (times) => {
                    if (times > 0) return null; // Stop retrying immediately if probe fails
                    return 0;
                }
            });

            // Wait for connection to succeed or fail
            await new Promise((resolve, reject) => {
                const onReady = () => {
                    client.removeListener('error', onError);
                    resolve();
                };
                const onError = (err) => {
                    client.removeListener('ready', onReady);
                    reject(err);
                };
                client.once('ready', onReady);
                client.once('error', onError);
            });

            // Success! Reconfigure for normal resilient operation
            client.options.maxRetriesPerRequest = 3;
            client.options.retryStrategy = (times) => Math.min(times * 200, 5000);

            // Enforce volatile-lru so TTL-bounded cache/rate-limit keys evict safely under memory pressure
            // while persistent keys without TTL (BullMQ queues, Bloom filter bitsets) are never evicted.
            try {
                await client.config('SET', 'maxmemory-policy', 'volatile-lru');
            } catch (configErr) {
                logger.warn('[Redis] Could not set maxmemory-policy to volatile-lru. If using managed Redis, ignore this. ' + configErr.message);
            }

            client.on('error', (err) => {
                if (err.code === 'ECONNREFUSED' && !process.env.REDIS_URL && !process.env.REDIS_HOST) return; // Mute log noise locally
                logger.warn('[Redis] TCP client error: ' + err.message);
            });

            redisClient = client;
            redisDriver = 'tcp';
            logger.info('[Redis] TCP Redis client initialised and connected.');
            return redisClient;
        } catch (err) {
            logger.warn(`[Redis] TCP connection to ${safeTcpUrl} failed: ${err.message}. Falling back...`);
        }

        // 2. Try Upstash HTTP REST fallback if TCP failed
        const url = process.env.UPSTASH_REDIS_REST_URL;
        const token = process.env.UPSTASH_REDIS_REST_TOKEN;
        if (url && token) {
            try {
                redisClient = new UpstashRedis({ url, token });
                redisDriver = 'upstash';
                logger.info('[Redis] Upstash Redis client initialised (HTTP mode).');
                return redisClient;
            } catch (err) {
                logger.error('[Redis] Failed to initialise Upstash client: ' + err.message);
            }
        }

        // 3. Complete Fallback
        logger.warn('[Redis] No Redis configuration succeeded. Running in-memory fallbacks.');
        redisClient = null;
        redisDriver = null;
        connectionPromise = null; // Reset so the next call can retry (e.g. after a K8s Redis sidecar starts)
        return null;
    })();

    return connectionPromise;
};

export const getRedisClient = () => redisClient;
export const getRedisDriver = () => redisDriver;

export const checkRedisConnection = async () => {
    if (!redisClient) return false;
    try {
        return (await redisClient.ping()) === 'PONG';
    } catch (err) {
        logger.warn('[Redis] Health check failed: ' + err.message);
        return false;
    }
};

export const disconnectRedis = async () => {
    if (!redisClient) return;

    const client = redisClient;
    const driver = redisDriver;
    redisClient = null;
    redisDriver = null;
    connectionPromise = null;

    if (driver === 'tcp') {
        try {
            await client.quit();
            logger.info('[Redis] TCP client disconnected.');
        } catch (err) {
            logger.warn('[Redis] TCP disconnect failed: ' + err.message);
            client.disconnect();
        }
        return;
    }

    logger.info('[Redis] Upstash HTTP client released.');
};

export const deserialize = (raw) => {
    if (raw === null || raw === undefined || typeof raw !== 'string') return raw;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    const trimmed = raw.trim();
    if (
        (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
        try {
            return JSON.parse(trimmed);
        } catch {
            return raw;
        }
    }
    return raw;
};

export const redisGet = async (key) => {
    const client = redisClient;
    if (!client) return undefined;
    try {
        const raw = await client.get(key);
        return raw === null ? null : deserialize(raw);
    } catch (err) {
        logger.warn('[Redis] GET ' + key + ' failed: ' + err.message);
        return undefined;
    }
};

export const redisSet = async (key, ttlSeconds, value) => {
    const client = redisClient;
    if (!client) return false;
    try {
        const payload = getRedisDriver() === 'tcp' && typeof value !== 'string' 
            ? JSON.stringify(value) 
            : value;
        await client.setex(key, ttlSeconds, payload);
        return true;
    } catch (err) {
        logger.warn('[Redis] SET ' + key + ' failed: ' + err.message);
        return false;
    }
};

export const redisDel = async (...keys) => {
    const client = redisClient;
    const flatKeys = keys.flat().filter(Boolean);
    if (!client || flatKeys.length === 0) return;
    try {
        await client.del(...flatKeys);
    } catch (err) {
        logger.warn('[Redis] DEL ' + flatKeys.join(',') + ' failed: ' + err.message);
    }
};

export const redisUnlink = async (...keys) => {
    const client = redisClient;
    const flatKeys = keys.flat().filter(Boolean);
    if (!client || flatKeys.length === 0) return 0;

    let removed = 0;
    const CHUNK_SIZE = 500;
    for (let i = 0; i < flatKeys.length; i += CHUNK_SIZE) {
        const chunk = flatKeys.slice(i, i + CHUNK_SIZE);
        try {
            if (typeof client.unlink === 'function') {
                const count = await client.unlink(...chunk);
                removed += Number(count) || chunk.length;
            } else {
                const count = await client.del(...chunk);
                removed += Number(count) || chunk.length;
            }
        } catch (err) {
            // Fallback to DEL if UNLINK is unsupported on an older proxy
            try {
                const count = await client.del(...chunk);
                removed += Number(count) || chunk.length;
            } catch (delErr) {
                logger.warn('[Redis] UNLINK/DEL failed: ' + (delErr?.message || err.message));
            }
        }
    }
    return removed;
};

export const redisMGet = async (...keys) => {
    const client = redisClient;
    const flatKeys = keys.flat().filter(Boolean);
    if (!client || flatKeys.length === 0) return [];

    const results = [];
    const CHUNK_SIZE = 200;
    try {
        for (let i = 0; i < flatKeys.length; i += CHUNK_SIZE) {
            const chunk = flatKeys.slice(i, i + CHUNK_SIZE);
            const rawValues = await client.mget(...chunk);
            if (Array.isArray(rawValues)) {
                for (const raw of rawValues) {
                    results.push(raw === null || raw === undefined ? null : deserialize(raw));
                }
            }
        }
        return results;
    } catch (err) {
        logger.warn('[Redis] MGET failed: ' + err.message);
        return [];
    }
};

const INCR_EXPIRE_LUA = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count
`;

const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
else
    return 0
end
`;

export const redisAcquireLock = async (key, token, ttlSeconds) => {
    const client = redisClient;
    if (!client) return false;
    const ttl = Math.max(1, Math.ceil(Number(ttlSeconds) || 1));
    const lockToken = String(token);
    try {
        let res;
        if (redisDriver === 'tcp') {
            res = await client.set(key, lockToken, 'EX', ttl, 'NX');
        } else {
            res = await client.set(key, lockToken, { ex: ttl, nx: true });
        }
        return res === 'OK' || res === true || res === 1;
    } catch (err) {
        logger.warn('[Redis] Acquire lock ' + key + ' failed: ' + err.message);
        return false;
    }
};

export const redisReleaseLock = async (key, token) => {
    const client = redisClient;
    if (!client) return false;
    const lockToken = String(token);
    try {
        let res;
        if (typeof client.eval === 'function') {
            if (redisDriver === 'tcp') {
                res = await client.eval(RELEASE_LOCK_LUA, 1, key, lockToken);
            } else {
                res = await client.eval(RELEASE_LOCK_LUA, [key], [lockToken]);
            }
            return Number(res) === 1;
        }
        return false;
    } catch (err) {
        logger.warn('[Redis] Release lock ' + key + ' failed: ' + err.message);
        return false;
    }
};

export const redisIncr = async (key, safetyTtlSeconds = 604800) => {
    const client = redisClient;
    if (!client) return null;
    try {
        if (typeof client.eval === 'function') {
            if (redisDriver === 'tcp') {
                return await client.eval(INCR_EXPIRE_LUA, 1, key, safetyTtlSeconds);
            }
            return await client.eval(INCR_EXPIRE_LUA, [key], [safetyTtlSeconds]);
        }
        const count = await client.incr(key);
        if (count === 1) await client.expire(key, safetyTtlSeconds);
        return count;
    } catch (err) {
        logger.warn('[Redis] INCR ' + key + ' failed: ' + err.message);
        return null;
    }
};

export const redisGetDel = async (key) => {
    const client = redisClient;
    if (!client) return undefined;
    try {
        // Both ioredis (since 6.2+) and Upstash Redis support GETDEL natively
        const raw = await client.getdel(key);
        return raw === null ? null : deserialize(raw);
    } catch (err) {
        logger.warn('[Redis] GETDEL ' + key + ' failed: ' + err.message);
        return undefined;
    }
};

export const redisScan = async (cursor, matchPattern, count = 100) => {
    const client = redisClient;
    if (!client) return [0, []];
    try {
        if (redisDriver === 'tcp') {
            return await client.scan(cursor, 'MATCH', matchPattern, 'COUNT', count);
        } else {
            return await client.scan(cursor, { match: matchPattern, count });
        }
    } catch (err) {
        logger.warn('[Redis] SCAN failed: ' + err.message);
        return [0, []];
    }
};

/**
 * Pure cursor-normalized SCAN loop helper (safe against ioredis string "0" cursors).
 */
export const scanAllWithClient = async (scanFn, pattern, count = 100, maxIterations = 10000) => {
    const keys = [];
    const seen = new Set();
    let cursor = '0';
    let iterations = 0;

    do {
        const result = await scanFn(cursor, pattern, count);
        if (!Array.isArray(result) || result.length < 2) break;
        const [nextCursor, batch] = result;
        if (Array.isArray(batch)) {
            for (const k of batch) {
                if (!seen.has(k)) {
                    seen.add(k);
                    keys.push(k);
                }
            }
        }
        cursor = (nextCursor === null || nextCursor === undefined) ? '0' : String(nextCursor);
        iterations++;
    } while (cursor !== '0' && iterations < maxIterations);

    return keys;
};

export const redisScanAll = async (pattern, count = 100) => {
    const client = redisClient;
    if (!client) return [];
    try {
        return await scanAllWithClient(redisScan, pattern, count);
    } catch (err) {
        logger.warn('[Redis] SCAN ALL failed for ' + pattern + ': ' + err.message);
        return [];
    }
};

// Export functions for external use

export default {
    connect: connectRedis,
    get: getRedisClient,
    check: checkRedisConnection,
    disconnect: disconnectRedis,
    maskUrl: maskRedisUrl,
    safeGet: redisGet,
    safeSet: redisSet,
    safeDel: redisDel,
    safeUnlink: redisUnlink,
    safeMGet: redisMGet,
    safeIncr: redisIncr,
    safeGetDel: redisGetDel,
    safeScan: redisScan,
    safeScanAll: redisScanAll,
    acquireLock: redisAcquireLock,
    releaseLock: redisReleaseLock,
};
