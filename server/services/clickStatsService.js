import crypto from 'node:crypto';
import Url from '../models/Url.js';
import User from '../models/User.js';
import logger from '../utils/logger.js';
import {
    redisIncr,
    getRedisClient,
    redisAcquireLock,
    redisReleaseLock,
    redisScanAll,
} from '../config/redis.js';

// Buffer configuration
const BATCH_SIZE = 100;
const PIPELINE_BATCH_SIZE = 100;
const FLUSH_INTERVAL = 5000; // 5 seconds
const CLICK_KEY_TTL_SEC = 604800; // 7 days safety TTL
const PERMANENT_MONGO_CODES = new Set([2, 14, 121, 11000, 11001]);
const PERMANENT_ERROR_NAMES = new Set(['ValidationError', 'CastError', 'StrictModeError']);

let clickBuffer = new Map(); // Map<urlId, count> (Fallback)
let userClickBuffer = new Map(); // Map<userId, count> (Fallback)
let flushTimer = null;
let isFlushing = false;
let pendingClickCount = 0; // Opt 4: Track if this worker queued clicks to Redis

const unwrapPipelineValue = (entry) => (Array.isArray(entry) ? entry[1] : entry);

/**
 * Drain matching counter keys from Redis via cursor-safe SCAN + batched pipeline GETDEL.
 */
const drainCounterKeys = async (redis, pattern, prefix) => {
    const keys = await redisScanAll(pattern, 100);
    const drained = [];

    for (let i = 0; i < keys.length; i += PIPELINE_BATCH_SIZE) {
        const chunk = keys.slice(i, i + PIPELINE_BATCH_SIZE);
        const pipe = redis.pipeline();
        for (const key of chunk) {
            pipe.getdel(key);
        }
        const results = await pipe.exec();
        if (!Array.isArray(results)) continue;

        for (let j = 0; j < chunk.length; j++) {
            const entry = results[j];
            if (Array.isArray(entry) && entry[0]) continue;
            const raw = unwrapPipelineValue(entry);
            const count = parseInt(raw, 10);
            if (Number.isFinite(count) && count > 0) {
                drained.push({ id: chunk[j].slice(prefix.length), count });
            }
        }
    }

    return drained;
};

/**
 * Filter a failed bulkWrite batch to only transiently failed ops so succeeded ops are never double-counted.
 */
const extractFailedBulkOps = (ops, dbError) => {
    if (!Array.isArray(ops) || ops.length === 0) return [];

    if (Array.isArray(dbError?.writeErrors) && dbError.writeErrors.length > 0) {
        const failed = [];
        for (const we of dbError.writeErrors) {
            if (PERMANENT_MONGO_CODES.has(we.code)) continue;
            if (typeof we.index === 'number' && we.index >= 0 && we.index < ops.length) {
                failed.push(ops[we.index]);
            }
        }
        return failed;
    }

    if (PERMANENT_ERROR_NAMES.has(dbError?.name) || PERMANENT_MONGO_CODES.has(dbError?.code)) {
        return [];
    }

    return ops;
};

const restoreUrlOps = async (redis, failedOps) => {
    if (failedOps.length === 0) return;
    if (redis) {
        for (let i = 0; i < failedOps.length; i += PIPELINE_BATCH_SIZE) {
            const chunk = failedOps.slice(i, i + PIPELINE_BATCH_SIZE);
            try {
                const pipe = redis.pipeline();
                for (const op of chunk) {
                    const key = `ls:click:url:${op.updateOne.filter._id}`;
                    pipe.incrby(key, op.updateOne.update.$inc.clicks);
                    pipe.expire(key, CLICK_KEY_TTL_SEC);
                }
                await pipe.exec();
                pendingClickCount += chunk.length;
            } catch (redisErr) {
                logger.error(`[ClickStats] Failed to restore URL clicks to Redis: ${redisErr.message}`);
            }
        }
    } else {
        for (const op of failedOps) {
            const urlId = op.updateOne.filter._id;
            const count = op.updateOne.update.$inc.clicks;
            clickBuffer.set(urlId, (clickBuffer.get(urlId) || 0) + count);
        }
    }
};

const restoreUserOps = async (redis, failedOps) => {
    if (failedOps.length === 0) return;
    if (redis) {
        for (let i = 0; i < failedOps.length; i += PIPELINE_BATCH_SIZE) {
            const chunk = failedOps.slice(i, i + PIPELINE_BATCH_SIZE);
            try {
                const pipe = redis.pipeline();
                for (const op of chunk) {
                    const key = `ls:click:user:${op.updateOne.filter._id}`;
                    pipe.incrby(key, op.updateOne.update.$inc['clickUsage.count']);
                    pipe.expire(key, CLICK_KEY_TTL_SEC);
                }
                await pipe.exec();
                pendingClickCount += chunk.length;
            } catch (redisErr) {
                logger.error(`[ClickStats] Failed to restore User clicks to Redis: ${redisErr.message}`);
            }
        }
    } else {
        for (const op of failedOps) {
            const userId = op.updateOne.filter._id;
            const count = op.updateOne.update.$inc['clickUsage.count'];
            userClickBuffer.set(userId, (userClickBuffer.get(userId) || 0) + count);
        }
    }
};

/**
 * Flushes the buffered click counts to the database using bulkWrite
 */
const flushBuffer = async () => {
    if (isFlushing) return;

    const redis = getRedisClient();
    
    // Opt 4: If using Redis and no clicks were queued by this worker recently, skip flush
    if (redis && pendingClickCount === 0) {
        return;
    }

    const urlOps = [];
    const userOps = [];
    let acquiredLock = false;
    let lockToken = null;

    isFlushing = true;

    try {
        if (redis) {
            // Acquire token-verified distributed lock to prevent multi-pod race conditions
            lockToken = crypto.randomUUID();
            acquiredLock = await redisAcquireLock('ls:lock:flush', lockToken, 10);
            if (!acquiredLock) return; // Another worker is currently flushing
            
            // Reset count since we are about to flush the entire Redis queue
            pendingClickCount = 0;

            // --- Process URL & User Clicks from Redis (SCAN ALL + batched pipeline GETDEL) ---
            const [urlEntries, userEntries] = await Promise.all([
                drainCounterKeys(redis, 'ls:click:url:*', 'ls:click:url:'),
                drainCounterKeys(redis, 'ls:click:user:*', 'ls:click:user:'),
            ]);

            for (const { id, count } of urlEntries) {
                urlOps.push({
                    updateOne: {
                        filter: { _id: id },
                        update: { $inc: { clicks: count } }
                    }
                });
            }

            for (const { id, count } of userEntries) {
                userOps.push({
                    updateOne: {
                        filter: { _id: id },
                        update: { $inc: { 'clickUsage.count': count } }
                    }
                });
            }
        } else {
            // --- Fallback: Process URL Clicks from in-memory Map ---
            if (clickBuffer.size > 0) {
                const urlBufferToProcess = new Map(clickBuffer);
                clickBuffer.clear();

                for (const [urlId, count] of urlBufferToProcess) {
                    urlOps.push({
                        updateOne: {
                            filter: { _id: urlId },
                            update: { $inc: { clicks: count } }
                        }
                    });
                }
            }

            // --- Fallback: Process User Clicks from in-memory Map ---
            if (userClickBuffer.size > 0) {
                const userBufferToProcess = new Map(userClickBuffer);
                userClickBuffer.clear();

                for (const [userId, count] of userBufferToProcess) {
                    userOps.push({
                        updateOne: {
                            filter: { _id: userId },
                            update: { $inc: { 'clickUsage.count': count } }
                        }
                    });
                }
            }
        }

        // --- Execute Bulk Writes Independently (prevents cross-collection double-counting) ---
        if (urlOps.length > 0 || userOps.length > 0) {
            const [urlResult, userResult] = await Promise.allSettled([
                urlOps.length > 0 ? Url.bulkWrite(urlOps, { ordered: false }) : Promise.resolve(),
                userOps.length > 0 ? User.bulkWrite(userOps, { ordered: false }) : Promise.resolve(),
            ]);

            if (urlResult.status === 'rejected') {
                const failedUrlOps = extractFailedBulkOps(urlOps, urlResult.reason);
                logger.error(
                    `[ClickStats] URL bulkWrite failed (${urlResult.reason?.message}). Restoring ${failedUrlOps.length}/${urlOps.length} failed op(s).`
                );
                await restoreUrlOps(redis, failedUrlOps);
            }

            if (userResult.status === 'rejected') {
                const failedUserOps = extractFailedBulkOps(userOps, userResult.reason);
                logger.error(
                    `[ClickStats] User bulkWrite failed (${userResult.reason?.message}). Restoring ${failedUserOps.length}/${userOps.length} failed op(s).`
                );
                await restoreUserOps(redis, failedUserOps);
            }
        }
    } catch (error) {
        logger.error(`[ClickStats] Flush Error: ${error.message}`);
    } finally {
        if (acquiredLock && redis && lockToken) {
            await redisReleaseLock('ls:lock:flush', lockToken);
        }
        isFlushing = false;
    }
};

/**
 * Starts the flush timer
 */
// Starts the flush timer (unref to prevent event loop blocking)
const startFlushTimer = () => {
    if (!flushTimer) {
        flushTimer = setInterval(flushBuffer, FLUSH_INTERVAL).unref();
    }
};

startFlushTimer();

/**
 * Queues a click increment for a specific URL
 * @param {string} urlId - The MongoDB _id of the URL
 */
export const queueClickIncrement = async (urlId) => {
    try {
        const idStr = urlId.toString();
        const redis = getRedisClient();

        if (redis) {
            // Atomic increment with a 7-day safety TTL to protect against eviction
            await redisIncr(`ls:click:url:${idStr}`, 604800);
            pendingClickCount++;
        } else {
            // Fallback in-memory Map with emergency OOM cap (max 10,000 keys)
            if (clickBuffer.size < 10000 || clickBuffer.has(idStr)) {
                const currentCheck = clickBuffer.get(idStr) || 0;
                clickBuffer.set(idStr, currentCheck + 1);
            }

            // Immediate flush if buffer gets too large
            if (clickBuffer.size >= BATCH_SIZE && !isFlushing) {
                flushBuffer().catch((err) => logger.error(`[ClickStats] Triggered flush error: ${err.message}`));
            }
        }
    } catch (error) {
        logger.error(`[ClickStats] Queue Error: ${error.message}`);
    }
};

/**
 * Queues a click increment for a specific User
 * @param {string} userId - The MongoDB _id of the User
 */
export const queueUserClickIncrement = async (userId) => {
    try {
        const idStr = userId.toString();
        const redis = getRedisClient();

        if (redis) {
            // Atomic increment with a 7-day safety TTL to protect against eviction
            await redisIncr(`ls:click:user:${idStr}`, CLICK_KEY_TTL_SEC);
            pendingClickCount++;
        } else {
            // Fallback in-memory Map with emergency OOM cap (max 10,000 keys)
            if (userClickBuffer.size < 10000 || userClickBuffer.has(idStr)) {
                const current = userClickBuffer.get(idStr) || 0;
                userClickBuffer.set(idStr, current + 1);
            }

            if (userClickBuffer.size >= BATCH_SIZE && !isFlushing) {
                flushBuffer().catch((err) => logger.error(`[ClickStats] Triggered user flush error: ${err.message}`));
            }
        }
    } catch (error) {
        logger.error(`[ClickStats] User Queue Error: ${error.message}`);
    }
};

/**
 * Flush all pending click counts to DB and stop the timer.
 * Call this during graceful shutdown to prevent data loss.
 */
export const flushAndStop = async () => {
    if (flushTimer) {
        clearInterval(flushTimer);
        flushTimer = null;
    }
    await flushBuffer();
};
