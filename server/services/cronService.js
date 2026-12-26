import crypto from 'node:crypto';
import { scanPendingLinks, scanUncheckedLinks, scanStaleLinks } from './safeBrowsingService.js';
import { processExpiredSubscriptions } from './subscriptionService.js';
import { processExpiredBans, processScheduledChangelogs } from './banScheduler.js';
import logger from '../utils/logger.js';
import { getRedisClient, redisAcquireLock, redisReleaseLock } from '../config/redis.js';

// Intervals
const FIVE_MINUTES = 5 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;
const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;

let safetyScanInterval = null;
let backlogScanInterval = null;
let staleScanInterval = null;
let subscriptionSweepInterval = null;

/**
 * Execute a scheduled job guarded by a cross-driver Redis interval lock.
 * Keeps the lease on success to deduplicate multi-pod runs within the interval window,
 * and releases the lock safely (token-verified) if the job throws so the next tick can retry.
 */
const runWithIntervalLock = async (lockKey, ttlSeconds, jobLabel, fn) => {
    const redis = getRedisClient();
    let lockToken = null;
    try {
        if (redis) {
            lockToken = crypto.randomUUID();
            const acquired = await redisAcquireLock(lockKey, lockToken, ttlSeconds);
            if (!acquired) {
                return;
            }
        }
        await fn();
    } catch (err) {
        logger.error(`[Cron] ${jobLabel} error: ${err.message}`);
        if (lockToken) {
            await redisReleaseLock(lockKey, lockToken);
        }
    }
};

// Start all background jobs
export const startCronJobs = () => {
    if (process.env.DISABLE_IN_PROCESS_CRON === 'true') {
        logger.info('[Cron] In-process background jobs disabled (K8s CronJobs active).');
        return;
    }
    if (safetyScanInterval) return; // Already running

    logger.info('[Cron] Starting background jobs...');

    // 1. Safe Browsing Retry Worker
    // Retries 'pending' checks that failed during real-time creation
    let isScanning = false;
    safetyScanInterval = setInterval(async () => {
        if (isScanning) return;
        isScanning = true;
        try {
            // Lock for 270 seconds (4.5 minutes) to cover the 5-minute interval
            await runWithIntervalLock('ls:lock:cron:safety', 270, 'Safety scan', scanPendingLinks);
        } finally {
            isScanning = false;
        }
    }, FIVE_MINUTES).unref();
    
    logger.info('[Cron] Safe Browsing retry worker started (Every 5 mins)');

    // 2. Backlog Scanner (Unchecked Links)
    // Catches links that were missed or skipped (bulk imports, system downtime)
    backlogScanInterval = setInterval(async () => {
        // Lock for 3300 seconds (55 minutes) to cover the 1-hour interval
        await runWithIntervalLock('ls:lock:cron:backlog', 3300, 'Backlog scan', scanUncheckedLinks);
    }, ONE_HOUR).unref();
    logger.info('[Cron] Safe Browsing backlog scanner started (Every 1 hour)');

    // 3. Stale Links Scanner (Re-checks active links older than 30 days)
    staleScanInterval = setInterval(async () => {
        // Lock for 23 hours to prevent multi-container cluster duplication
        await runWithIntervalLock('ls:lock:cron:stale', 82800, 'Stale links scan', scanStaleLinks);
    }, TWENTY_FOUR_HOURS).unref();
    logger.info('[Cron] Safe Browsing stale link scanner started (Every 24 hours)');

    // 4. Subscription & Ban Expiration Worker
    // Automatically sweeps expired subscriptions, temporary bans, and publishes scheduled changelogs
    subscriptionSweepInterval = setInterval(async () => {
        // Lock for 3300 seconds (55 minutes) to prevent duplicate runs across multi-container clusters
        await runWithIntervalLock('ls:lock:cron:subs_bans', 3300, 'Subscription/Ban sweep', async () => {
            await processExpiredSubscriptions();
            await processExpiredBans();
            await processScheduledChangelogs();
        });
    }, ONE_HOUR).unref();
    logger.info('[Cron] Subscription & Ban lifecycle worker started (Every 1 hour)');
};

// Stop jobs (for graceful shutdown)
export const stopCronJobs = () => {
    if (safetyScanInterval) {
        clearInterval(safetyScanInterval);
        safetyScanInterval = null;
    }
    if (backlogScanInterval) {
        clearInterval(backlogScanInterval);
        backlogScanInterval = null;
    }
    if (staleScanInterval) {
        clearInterval(staleScanInterval);
        staleScanInterval = null;
    }
    if (subscriptionSweepInterval) {
        clearInterval(subscriptionSweepInterval);
        subscriptionSweepInterval = null;
    }
    logger.info('[Cron] All background jobs stopped.');
};
