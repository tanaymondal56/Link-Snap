import crypto from 'node:crypto';
import { getRedisClient, redisAcquireLock, redisReleaseLock } from '../config/redis.js';
import User from '../models/User.js';
import Url from '../models/Url.js';
import { getReservedWords } from '../config/reservedWords.js';
import logger from '../utils/logger.js';

// Configuration for Bloom Filters
// 1,000,000 capacity, 1% false positive rate -> m = 9,585,058 bits (~1.2MB), k = 7
const BF_SIZE_BITS = 10000000;
const BF_HASH_COUNT = 7;
// 50 items * 7 SETBIT commands = 350 commands per pipeline batch (safe for Upstash HTTP limits)
const PIPELINE_BATCH_ITEMS = 50;
const RESEED_COOLDOWN_MS = 60_000;

const KEYS = {
    usernames: 'ls:bf:usernames',
    urls: 'ls:bf:urls',
    seeded: 'ls:bf:seeded',
    lock: 'ls:lock:bf:seeding'
};

/**
 * Generate k bit offsets for a given string using a single SHA-256 hash digest.
 */
const getOffsets = (value, filterName, size = BF_SIZE_BITS, k = BF_HASH_COUNT) => {
    // Usernames are case-insensitive; URLs/aliases are case-sensitive
    const normalized = filterName === 'usernames'
        ? String(value).toLowerCase().trim()
        : String(value).trim();
        
    const hash = crypto.createHash('sha256').update(normalized).digest();
    const offsets = [];
    for (let j = 0; j < k; j++) {
        offsets.push(hash.readUInt32LE(j * 4) % size);
    }
    return offsets;
};

/**
 * Add a value to the specified Bloom Filter.
 */
export const bloomAdd = async (filterName, value) => {
    const redis = getRedisClient();
    if (!redis) return;

    const key = KEYS[filterName];
    if (!key) {
        logger.warn(`[BloomFilter] Unknown filter: ${filterName}`);
        return;
    }

    try {
        const offsets = getOffsets(value, filterName);
        const pipeline = redis.pipeline();
        offsets.forEach(offset => pipeline.setbit(key, offset, 1));
        await pipeline.exec();
    } catch (err) {
        logger.error(`[BloomFilter] Failed to add '${value}' to ${filterName}: ${err.message}`);
    }
};

let isSeededCache = false;
let lastSeededCheck = 0;
let lastBackgroundReseed = 0;

const unwrapPipelineValue = (entry) => (Array.isArray(entry) ? entry[1] : entry);

const triggerBackgroundReseed = () => {
    const now = Date.now();
    if (now - lastBackgroundReseed < RESEED_COOLDOWN_MS) return;
    lastBackgroundReseed = now;
    seedBloomFilters(true).catch((err) => {
        logger.error(`[BloomFilter] Background self-heal reseed failed: ${err.message}`);
    });
};

/**
 * Check if the Bloom Filter has been successfully seeded in Redis AND its bitmap keys exist.
 * Caches the result in memory for 30s to eliminate redundant roundtrips.
 */
export const isBloomFilterReady = async () => {
    const now = Date.now();
    if (isSeededCache && now - lastSeededCheck < 30000) {
        return true;
    }
    const redis = getRedisClient();
    if (!redis) return false;
    try {
        const pipe = redis.pipeline();
        pipe.get(KEYS.seeded);
        pipe.exists(KEYS.urls);
        pipe.exists(KEYS.usernames);
        const results = await pipe.exec();
        if (!Array.isArray(results) || results.length < 3) {
            isSeededCache = false;
            return false;
        }

        const seeded = unwrapPipelineValue(results[0]);
        const urlsExists = Number(unwrapPipelineValue(results[1])) === 1;
        const usersExists = Number(unwrapPipelineValue(results[2])) === 1;
        const ready = (seeded === 'true' || seeded === true) && urlsExists && usersExists;

        isSeededCache = ready;
        lastSeededCheck = now;

        if (!ready) {
            triggerBackgroundReseed();
        }
        return ready;
    } catch {
        isSeededCache = false;
        return false;
    }
};

/**
 * Check if a value probably exists in the specified Bloom Filter.
 * Returns true if it probably exists, false if it definitely does not.
 * If Redis or Bloom Filter is not initialized/seeded (or bitmap was wiped on restart),
 * returns true (fail-open to DB) and triggers self-healing background reseed.
 */
export const bloomExists = async (filterName, value) => {
    const redis = getRedisClient();
    if (!redis) return true; // Fail-open (fall back to checking DB/cache)

    // Critical: If the Bloom Filter has not been seeded yet, return true so caller queries DB
    const isReady = await isBloomFilterReady();
    if (!isReady) {
        return true;
    }

    const key = KEYS[filterName];
    if (!key) return true;

    try {
        const offsets = getOffsets(value, filterName);
        const pipeline = redis.pipeline();
        // Piggyback EXISTS in the same single-roundtrip pipeline to catch Redis restarts
        // immediately even within the 30s isSeededCache window.
        pipeline.exists(key);
        offsets.forEach(offset => pipeline.getbit(key, offset));
        const results = await pipeline.exec();
        
        if (!Array.isArray(results) || results.length < offsets.length + 1) return true;

        const keyExists = Number(unwrapPipelineValue(results[0])) === 1;
        if (!keyExists) {
            // Redis was wiped/restarted or bitmap key was evicted: fail-open & self-heal
            isSeededCache = false;
            lastSeededCheck = 0;
            logger.warn(`[BloomFilter] Bitmap key '${key}' missing in Redis — failing open to DB and triggering reseed.`);
            triggerBackgroundReseed();
            return true;
        }

        return results.slice(1).every(res => {
            if (Array.isArray(res) && res[0]) return true; // Fail-open on per-command error
            const val = unwrapPipelineValue(res);
            return val === 1;
        });
    } catch (err) {
        logger.error(`[BloomFilter] Error checking '${value}' in ${filterName}: ${err.message}`);
        return true; // Fail-open (assume it exists so we query DB)
    }
};

/**
 * Stream records from MongoDB and seed the Bloom Filters.
 * Uses a token-verified Redis lock to ensure only one replica seeds the filters.
 */
export const seedBloomFilters = async (force = false) => {
    const redis = getRedisClient();
    if (!redis) {
        logger.warn('[BloomFilter] Redis is not connected. Skipping seeding.');
        return;
    }

    let lockToken = null;
    let lockAcquired = false;
    const tempUserKey = `${KEYS.usernames}:temp`;
    const tempUrlKey = `${KEYS.urls}:temp`;

    try {
        // 1. Check if already seeded (verify both flag and actual bitmap keys exist)
        if (!force) {
            const checkPipe = redis.pipeline();
            checkPipe.get(KEYS.seeded);
            checkPipe.exists(KEYS.urls);
            checkPipe.exists(KEYS.usernames);
            const checkRes = await checkPipe.exec();
            if (Array.isArray(checkRes) && checkRes.length >= 3) {
                const alreadySeeded = unwrapPipelineValue(checkRes[0]);
                const urlsExist = Number(unwrapPipelineValue(checkRes[1])) === 1;
                const usersExist = Number(unwrapPipelineValue(checkRes[2])) === 1;
                if ((alreadySeeded === 'true' || alreadySeeded === true) && urlsExist && usersExist) {
                    isSeededCache = true;
                    lastSeededCheck = Date.now();
                    logger.info('[BloomFilter] Filters are already seeded.');
                    return;
                }
            }
        }

        // 2. Try to acquire the seeding lock (TTL of 10 minutes to prevent deadlocks)
        lockToken = crypto.randomUUID();
        lockAcquired = await redisAcquireLock(KEYS.lock, lockToken, 600);

        if (!lockAcquired) {
            logger.info('[BloomFilter] Another instance is currently seeding. Skipping.');
            return;
        }

        logger.info('[BloomFilter] Starting Bloom Filter seeding...');

        // Clear any old temp keys first
        await redis.del(tempUserKey, tempUrlKey);

        // A. Seed Usernames & Reserved Words
        logger.info('[BloomFilter] Seeding usernames and reserved words...');
        const userCursor = User.find().select('username').lean().cursor();
        let userPipeline = redis.pipeline();
        let userCount = 0;
        let pendingUserBatch = 0;

        const flushUserPipeline = async () => {
            if (pendingUserBatch > 0) {
                await userPipeline.exec();
                userPipeline = redis.pipeline();
                pendingUserBatch = 0;
            }
        };

        const reservedList = getReservedWords();
        for (const word of reservedList) {
            const offsets = getOffsets(word, 'usernames');
            offsets.forEach(offset => userPipeline.setbit(tempUserKey, offset, 1));
            userCount++;
            pendingUserBatch++;
            if (pendingUserBatch >= PIPELINE_BATCH_ITEMS) {
                await flushUserPipeline();
            }
        }
        
        for (let user = await userCursor.next(); user != null; user = await userCursor.next()) {
            if (user.username) {
                const offsets = getOffsets(user.username, 'usernames');
                offsets.forEach(offset => userPipeline.setbit(tempUserKey, offset, 1));
                userCount++;
                pendingUserBatch++;
                
                if (pendingUserBatch >= PIPELINE_BATCH_ITEMS) {
                    await flushUserPipeline();
                }
            }
        }
        await flushUserPipeline();
        logger.info(`[BloomFilter] Successfully seeded ${userCount} usernames (including reserved words).`);

        // B. Seed URLs (shortId, customAlias, and reserved words)
        logger.info('[BloomFilter] Seeding URLs and reserved words...');
        const urlCursor = Url.find().select('shortId customAlias').lean().cursor();
        let urlPipeline = redis.pipeline();
        let urlCount = 0;
        let pendingUrlBatch = 0;

        const flushUrlPipeline = async () => {
            if (pendingUrlBatch > 0) {
                await urlPipeline.exec();
                urlPipeline = redis.pipeline();
                pendingUrlBatch = 0;
            }
        };

        for (const word of reservedList) {
            const offsets = getOffsets(word, 'urls');
            offsets.forEach(offset => urlPipeline.setbit(tempUrlKey, offset, 1));
            urlCount++;
            pendingUrlBatch++;
            if (pendingUrlBatch >= PIPELINE_BATCH_ITEMS) {
                await flushUrlPipeline();
            }
        }

        for (let url = await urlCursor.next(); url != null; url = await urlCursor.next()) {
            if (url.shortId) {
                const offsets = getOffsets(url.shortId, 'urls');
                offsets.forEach(offset => urlPipeline.setbit(tempUrlKey, offset, 1));
                urlCount++;
                pendingUrlBatch++;
            }
            if (url.customAlias) {
                const offsets = getOffsets(url.customAlias, 'urls');
                offsets.forEach(offset => urlPipeline.setbit(tempUrlKey, offset, 1));
                urlCount++;
                pendingUrlBatch++;
            }

            if (pendingUrlBatch >= PIPELINE_BATCH_ITEMS) {
                await flushUrlPipeline();
            }
        }
        await flushUrlPipeline();
        logger.info(`[BloomFilter] Successfully seeded ${urlCount} URL identifiers (including reserved words).`);

        // C. Rename/Swap Keys atomically
        // ioredis and Upstash handle RENAME command.
        // If the target key exists, it is overwritten atomically.
        if (userCount > 0) await redis.rename(tempUserKey, KEYS.usernames);
        if (urlCount > 0) await redis.rename(tempUrlKey, KEYS.urls);

        // Mark as seeded
        await redis.set(KEYS.seeded, 'true');
        isSeededCache = true;
        lastSeededCheck = Date.now();
        logger.info('[BloomFilter] Seeding complete and persistent flag set.');

    } catch (err) {
        logger.error(`[BloomFilter] Seeding process failed: ${err.message}`);
        // Clean up temp keys on failure (never blindly delete KEYS.lock — finally handles owned lock release)
        const currentRedis = getRedisClient();
        if (currentRedis) {
            await currentRedis.del(tempUserKey, tempUrlKey).catch(() => {});
        }
    } finally {
        if (lockAcquired && lockToken) {
            await redisReleaseLock(KEYS.lock, lockToken);
        }
    }
};
