import mongoose from 'mongoose';
import Url from '../models/Url.js';
import User from '../models/User.js';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { invalidateCache, getSubscriptionCache, setSubscriptionCache, applyJitter, coalesceInflight } from '../services/cacheService.js';
import { redisGet, redisSet, redisDel } from '../config/redis.js';
import { isReservedWord } from '../config/reservedWords.js';
import { isValidUrl } from '../utils/regexUtils.js';
import { incrementLinkUsage, checkAndIncrementClickUsage } from '../middleware/subscriptionMiddleware.js';
import { hasFeature, getUpgradeMessage } from '../services/subscriptionService.js';
import { getDeviceRedirectUrl } from '../services/deviceDetector.js';
import { trackVisit } from '../services/analyticsService.js';
import { getSettings } from '../utils/getSettings.js';
import { checkUrlsSafety, isMaliciousStatus } from '../services/safeBrowsingService.js';
import { getTimeBasedDestination, isLinkActive } from '../services/timeService.js';
import NotificationService from '../services/notificationService.js';
import logger from '../utils/logger.js';
import { invalidateAnalyticsCache } from './analyticsController.js';
import { bloomAdd } from '../services/bloomFilterService.js';
import { queueClickIncrement } from '../services/clickStatsService.js';
import { getPreviewUnlockToken } from '../utils/urlSecurity.js';
import { isInternalDomain } from './redirectController.js';
import { verifyTurnstileToken } from '../utils/turnstile.js';
import { getUserIP } from '../middleware/strictProxyGate.js';

// Extract domain from URL (safe - no network request)
const extractDomain = (url) => {
    try {
        const { hostname } = new URL(url);
        // Remove 'www.' prefix if present
        return hostname.replace(/^www\./i, '');
    } catch {
        return null;
    }
};

// Normalize URL - add https:// if missing
const normalizeUrl = (input) => {
    if (!input) return '';
    const trimmed = input.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
        return `https://${trimmed}`;
    }
    return trimmed;
};

// Check if URL points to our own domain (circular redirect prevention — port-aware)
const isCircularRedirect = (url) => {
    try {
        const targetHost = new URL(url).hostname.toLowerCase();
        if (isInternalDomain(targetHost)) {
            return true;
        }
        const ownRaw = process.env.CLIENT_URL || process.env.BASE_URL || '';
        if (!ownRaw) return false;
        const ownHost = (/^https?:\/\//i.test(ownRaw) ? new URL(ownRaw).hostname : ownRaw.split('/')[0].split(':')[0]).toLowerCase();
        return Boolean(ownHost) && (targetHost === ownHost || targetHost.endsWith(`.${ownHost}`));
    } catch {
        return false;
    }
};

// Helper to calculate expiration date from preset
const calculateExpiresAt = (expiresIn) => {
    if (!expiresIn || expiresIn === 'never') return null;
    
    const now = new Date();
    switch (expiresIn) {
        case '1h': return new Date(now.getTime() + 60 * 60 * 1000);
        case '24h': return new Date(now.getTime() + 24 * 60 * 60 * 1000);
        case '7d': return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        case '30d': return new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
        default: return null;
    }
};

// Validation Schema
const createUrlSchema = z.object({
    // Security: Enforce HTTP/HTTPS to prevent javascript: XSS attacks
    originalUrl: z.string().refine(isValidUrl, { message: "Invalid URL format. Only HTTP and HTTPS URLs are allowed." }),
    customAlias: z.string().min(3).max(20).regex(/^[a-zA-Z0-9-_]+$/, "Alias must be alphanumeric").optional().or(z.literal('')),
    title: z.string().optional(),
    // Link Expiration
    expiresIn: z.enum(['never', '1h', '24h', '7d', '30d']).optional(),
    expiresAt: z.string().datetime().optional().or(z.null()),  // ISO date string for custom
    // Password Protection
    password: z.string().min(4, "Password must be at least 4 characters").max(100).optional().or(z.literal('')),
    // Schedule Activation (Free feature)
    activeStartTime: z.string().datetime().optional().or(z.null()),
    // Time-Based Redirects (Pro/Business)
    timeRedirects: z.object({
        enabled: z.boolean().default(false),
        timezone: z.string().default('UTC'),
        rules: z.array(z.object({
            startTime: z.string().regex(/^\d{2}:\d{2}$/, "Time must be HH:MM format"),
            endTime: z.string().regex(/^\d{2}:\d{2}$/, "Time must be HH:MM format"),
            days: z.array(z.number().min(0).max(6)).default([]),
            destination: z.string().refine(isValidUrl, { message: "Invalid destination URL format. Only HTTP and HTTPS URLs are allowed." }),
            priority: z.number().default(0),
            label: z.string().optional()
        })).max(50, "Maximum 50 schedule rules allowed").default([]),
    }).optional(),
    // Device-Based Redirects (Pro/Business)
    deviceRedirects: z.object({
        enabled: z.boolean().default(false),
        rules: z.array(z.object({
            device: z.enum(['ios', 'android', 'mobile', 'desktop', 'tablet']),
            url: z.string().refine(isValidUrl, { message: "Invalid device redirect URL format. Only HTTP and HTTPS URLs are allowed." }),
            priority: z.number().default(0)
        })).max(50, "Maximum 50 device rules allowed").default([]),
    }).optional(),
});

// @desc    Get Public URL Shortener Config (Turnstile flag + site key when active)
// @route   GET /api/url/public-config
// @access  Public
const getPublicConfig = async (req, res, next) => {
    try {
        res.set('Cache-Control', 'no-store');
        const settings = await getSettings();
        const secretKey = process.env.TURNSTILE_SECRET_KEY?.trim() || '';
        const siteKey = process.env.TURNSTILE_SITE_KEY?.trim() || '';
        const turnstileAnonEnabled = Boolean(settings?.turnstileAnonEnabled === true && secretKey && siteKey);

        res.json({
            turnstileAnonEnabled,
            turnstileSiteKey: turnstileAnonEnabled ? siteKey : '',
            clientCacheEpoch: Number(settings?.clientCacheEpoch) || 1,
            clientCacheEpochUpdatedAt: settings?.clientCacheEpochUpdatedAt || null,
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Create Short URL
// @route   POST /api/url/shorten
// @access  Public/Private
const createShortUrl = async (req, res, next) => {
    try {
        // Optional Cloudflare Turnstile verification — ONLY for anonymous users when enabled by admin
        let prefetchedSettings = null;
        if (!req.user) {
            prefetchedSettings = await getSettings();
            if (prefetchedSettings?.turnstileAnonEnabled === true) {
                if (!process.env.TURNSTILE_SECRET_KEY?.trim()) {
                    return res.status(503).json({
                        message: 'Security verification is temporarily unavailable. Please try again later or sign in.',
                    });
                }
                const turnstileToken = req.body?.turnstileToken;
                if (typeof turnstileToken !== 'string' || !turnstileToken.trim()) {
                    return res.status(400).json({
                        message: 'Please complete the security verification challenge.',
                    });
                }
                const verification = await verifyTurnstileToken(turnstileToken, getUserIP(req));
                if (!verification.success) {
                    return res.status(403).json({
                        message: 'Security verification failed. Please retry the challenge.',
                    });
                }
            }
        }
        // Normalize URL: Prepend https:// if missing (User Experience)
        if (req.body.originalUrl && typeof req.body.originalUrl === 'string' && !/^https?:\/\//i.test(req.body.originalUrl)) {
            req.body.originalUrl = `https://${req.body.originalUrl}`;
        }

        // Normalize Device Redirect URLs: Prepend https:// if missing
        if (req.body.deviceRedirects?.rules && Array.isArray(req.body.deviceRedirects.rules)) {
            req.body.deviceRedirects.rules.forEach(rule => {
                if (rule.url && typeof rule.url === 'string' && !/^https?:\/\//i.test(rule.url)) {
                    rule.url = `https://${rule.url}`;
                }
            });
        }

        // Normalize Time Redirect URLs: Prepend https:// if missing
        if (req.body.timeRedirects?.rules && Array.isArray(req.body.timeRedirects.rules)) {
            req.body.timeRedirects.rules.forEach(rule => {
                if (rule.destination && typeof rule.destination === 'string' && !/^https?:\/\//i.test(rule.destination)) {
                    rule.destination = `https://${rule.destination}`;
                }
            });
        }

        // Security: Zod strips unknown fields and validates types, preventing NoSQL injection via req.body
        const result = createUrlSchema.safeParse(req.body);
        if (!result.success) {
            res.status(400);
            const errorMessage = result.error?.issues?.[0]?.message || 'Invalid request data';
            throw new Error(errorMessage);
        }

        const { originalUrl, customAlias, title, expiresIn, expiresAt, password } = result.data;
        const userId = req.user ? req.user._id : null;

        // Note: SSRF protection NOT needed here because:
        // 1. We only STORE the URL, we don't fetch it server-side
        // 2. Redirects are 302s - the USER's browser makes the request, not our server
        // If we ever add features that make server-side requests (link preview, validation),
        // use validateUrlSecurity() from utils/urlSecurity.js
        
        // Prevent Circular Redirects (Loop Protection)
        if (isCircularRedirect(originalUrl)) {
             res.status(400);
             throw new Error('You cannot shorten a URL that points to this service (Infinite Loop Prevention)');
        }

        // Check Feature: Custom Alias
        if (customAlias) {
             if (req.user && !hasFeature(req.user, 'custom_alias')) {
                 res.status(403);
                 throw new Error(getUpgradeMessage('custom_alias'));
             }
             if (!req.user && customAlias) {
                  // For public/anon users? Usually not allowed or limited.
                  // Assuming anon users cannot make custom aliases in this system based on plans
                  res.status(403);
                  throw new Error('Sign up to use custom aliases');
             }

            // Reserved words check using centralized config
            if (isReservedWord(customAlias)) {
                res.status(400);
                throw new Error('This alias is reserved and cannot be used');
            }
        }

       // Check Feature: Expiration
       if (expiresIn || expiresAt) {
            if (req.user && !hasFeature(req.user, 'link_expiration')) {
                 res.status(403);
                 throw new Error(getUpgradeMessage('link_expiration'));
            }
       }

        // Auto-generate title from domain if not provided
        const autoTitle = title || extractDomain(originalUrl) || 'Untitled Link';

        // Calculate expiration date
        let finalExpiresAt = null;

        if (!req.user) {
            // Enforce 7-day expiry for anonymous users
            finalExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        } else if (expiresAt) {
            // Custom date provided
            finalExpiresAt = new Date(expiresAt);
            if (finalExpiresAt <= new Date()) {
                res.status(400);
                throw new Error('Expiration date must be in the future');
            }
        } else if (expiresIn) {
            // Preset duration
            finalExpiresAt = calculateExpiresAt(expiresIn);
        }

        // Handle password
        let passwordHash = null;
        let isPasswordProtected = false;
        if (password && password.length >= 4) {
            if (req.user && !hasFeature(req.user, 'password_protection')) {
                 res.status(403);
                 throw new Error(getUpgradeMessage('password_protection'));
            }
            const salt = await bcrypt.genSalt(10);
            passwordHash = await bcrypt.hash(password, salt);
            isPasswordProtected = true;
        }

        // Handle device redirects (Pro/Business only)
        let deviceRedirectsData = null;
        if (result.data.deviceRedirects?.enabled) {
            // Check subscription tier AND status using hasFeature
            if (!req.user) {
                res.status(403);
                throw new Error('Device targeting requires an account');
            }
            if (!hasFeature(req.user, 'device_targeting')) {
                res.status(403);
                throw new Error('Device targeting is a Pro/Business feature');
            }
            
            // Normalize and validate device redirect URLs
            const processedRules = result.data.deviceRedirects.rules.map(rule => ({
                ...rule,
                url: normalizeUrl(rule.url)
            }));
            
            // Check for circular redirects
            const circularUrls = processedRules.filter(rule => isCircularRedirect(rule.url));
            if (circularUrls.length > 0) {
                res.status(400);
                throw new Error('Device redirect URLs cannot point to this service (circular redirect)');
            }
            
            deviceRedirectsData = {
                ...result.data.deviceRedirects,
                rules: processedRules
            };
        }

        // Handle Time-Based Redirects (Pro/Business only)
        let timeRedirectsData = null;
        if (result.data.timeRedirects?.enabled) {
            if (!req.user) {
                res.status(403);
                throw new Error('Time routing requires an account');
            }
            if (!hasFeature(req.user, 'time_redirects')) {
                res.status(403);
                throw new Error('Time routing is a Pro/Business feature');
            }
            
            // Normalize destination URLs
            const processedRules = result.data.timeRedirects.rules.map(rule => ({
                ...rule,
                destination: normalizeUrl(rule.destination)
            }));
            
            // Check for circular redirects
            const circularUrls = processedRules.filter(rule => isCircularRedirect(rule.destination));
            if (circularUrls.length > 0) {
                res.status(400);
                throw new Error('Time redirect URLs cannot point to this service (circular redirect)');
            }
            
            timeRedirectsData = {
                ...result.data.timeRedirects,
                rules: processedRules
            };
        }

        // Handle activeStartTime (Schedule Activation - Free feature)
        let activeStartTimeData = null;
        if (result.data.activeStartTime) {
            activeStartTimeData = new Date(result.data.activeStartTime);
            if (activeStartTimeData <= new Date()) {
                res.status(400);
                throw new Error('Schedule activation time must be in the future');
            }
        }

        // Safe Browsing Check at Creation Time (Bounded 800ms fast check)
        let initialSafetyStatus = 'unchecked';
        let initialSafetyDetails = null;
        let initialLastCheckedAt = undefined;

        try {
            const settings = prefetchedSettings || await getSettings();
            if (settings?.safeBrowsingAutoCheck && settings?.safeBrowsingEnabled) {
                const urlsToCheck = [originalUrl];
                if (deviceRedirectsData?.rules) {
                    deviceRedirectsData.rules.forEach(r => { if (r.url) urlsToCheck.push(r.url); });
                }
                if (timeRedirectsData?.rules) {
                    timeRedirectsData.rules.forEach(r => { if (r.destination) urlsToCheck.push(r.destination); });
                }

                // Fast bounded lookup (Redis cache hits in <1ms; API call bounded at 800ms)
                const safetyResult = await checkUrlsSafety(urlsToCheck, { timeoutMs: 800 });
                if (safetyResult.status === 'safe') {
                    initialSafetyStatus = 'safe';
                    initialLastCheckedAt = new Date();
                } else if (safetyResult.status === 'pending') {
                    initialSafetyStatus = 'pending';
                } else {
                    // Threat detected (phishing, malware, unwanted)
                    initialSafetyStatus = safetyResult.status;
                    initialSafetyDetails = safetyResult.details;
                    initialLastCheckedAt = new Date();
                }
            }
        } catch (checkErr) {
            logger.warn(`[SafeBrowsing] Fast creation check bypassed: ${checkErr.message}`);
            initialSafetyStatus = 'pending';
        }

        let newUrl;
        try {
            newUrl = await Url.create({
                originalUrl,
                customAlias: customAlias || undefined,
                title: autoTitle,
                createdBy: userId,
                expiresAt: finalExpiresAt,
                isPasswordProtected,
                passwordHash,
                deviceRedirects: deviceRedirectsData,
                activeStartTime: activeStartTimeData,
                timeRedirects: timeRedirectsData,
                safetyStatus: initialSafetyStatus,
                safetyDetails: initialSafetyDetails,
                lastCheckedAt: initialLastCheckedAt,
            });
            
            // Add identifiers to URLs Bloom Filter & evict any 60s negative-cache sentinel
            bloomAdd('urls', newUrl.shortId).catch(() => {});
            invalidateCache(newUrl.shortId).catch(() => {});
            if (newUrl.customAlias) {
                bloomAdd('urls', newUrl.customAlias).catch(() => {});
                invalidateCache(newUrl.customAlias).catch(() => {});
            }
        } catch (err) {
            // Handle race conditions where another pod creates the same custom alias at the exact same millisecond
            if (err.code === 11000 && err.keyPattern && err.keyPattern.customAlias) {
                res.status(400);
                throw new Error('This alias was just taken. Please choose another.', { cause: err });
            }
            throw err;
        }

        // Return without passwordHash (already excluded by select: false)
        // Increment usage for both Anonymous and Registered users (Fire-and-forget)
        incrementLinkUsage(req).catch(err => console.error('[Usage Tracking Error]', err));
        if (userId) {
            redisDel(`ls:overview:${userId}`).catch(() => {});
        }

        // Send aggregated notification to admins
        if (userId) {
            NotificationService.linkCreated(userId, newUrl._id, newUrl.shortId).catch(err => {
                logger.error(`[URL] Failed to send link created notification: ${err.message}`);
            });
        }

        // If the check timed out and was saved as pending, resolve in background
        if (initialSafetyStatus === 'pending') {
            (async () => {
                try {
                    const urlsToCheck = [originalUrl];
                    if (deviceRedirectsData?.rules) {
                        deviceRedirectsData.rules.forEach(r => { if (r.url) urlsToCheck.push(r.url); });
                    }
                    if (timeRedirectsData?.rules) {
                        timeRedirectsData.rules.forEach(r => { if (r.destination) urlsToCheck.push(r.destination); });
                    }
                    const safetyResult = await checkUrlsSafety(urlsToCheck, { timeoutMs: 5000 });
                    if (safetyResult.status !== 'pending') {
                        await Url.findByIdAndUpdate(newUrl._id, {
                            safetyStatus: safetyResult.status,
                            safetyDetails: safetyResult.details,
                            lastCheckedAt: new Date(),
                        });
                        await invalidateCache(newUrl.shortId);
                        if (newUrl.customAlias) await invalidateCache(newUrl.customAlias);
                    }
                } catch (bgErr) {
                    logger.error(`[SafeBrowsing] Background pending check error: ${bgErr.message}`);
                }
            })();
        }

        // Return without passwordHash (already excluded by select: false)
        res.status(201).json(newUrl);
    } catch (error) {
        next(error);
    }
};

const inflightOverviewRequests = new Map();

// @desc    Get Dashboard Overview Stats (single $facet aggregation + 60s Redis cache)
// @route   GET /api/url/overview-stats
// @access  Private
const getOverviewStats = async (req, res, next) => {
    try {
        const userId = req.user._id;
        const userIdStr = String(userId);
        const cacheKey = `ls:overview:${userIdStr}`;

        // Allow private browser ETag revalidation (304 Not Modified) while strictly forbidding proxy/CDN caching
        const setPrivateRevalidateHeaders = () => {
            res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
            res.removeHeader('Pragma');
            res.removeHeader('Expires');
            res.setHeader('Surrogate-Control', 'no-store');
        };

        const cached = await redisGet(cacheKey).catch(() => null);
        if (cached) {
            setPrivateRevalidateHeaders();
            return res.json(cached);
        }

        const payload = await coalesceInflight(inflightOverviewRequests, userIdStr, async () => {
            const ownerObjectId = new mongoose.Types.ObjectId(userId);
            const now = new Date();
            const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

            const linkProjection = {
                _id: 1,
                shortId: 1,
                customAlias: 1,
                originalUrl: 1,
                title: 1,
                clicks: 1,
                isActive: 1,
                createdAt: 1,
                expiresAt: 1,
                safetyStatus: 1,
            };

            const [facetResult] = await Url.aggregate([
                { $match: { createdBy: ownerObjectId } },
                {
                    $facet: {
                        summary: [
                            {
                                $group: {
                                    _id: null,
                                    totalLinks: { $sum: 1 },
                                    totalClicks: { $sum: { $ifNull: ['$clicks', 0] } },
                                    linksThisMonth: {
                                        $sum: { $cond: [{ $gte: ['$createdAt', startOfMonth] }, 1, 0] }
                                    },
                                    clicksThisMonth: {
                                        $sum: {
                                            $cond: [
                                                { $gte: ['$createdAt', startOfMonth] },
                                                { $ifNull: ['$clicks', 0] },
                                                0
                                            ]
                                        }
                                    }
                                }
                            }
                        ],
                        recentLinks: [
                            { $sort: { createdAt: -1 } },
                            { $limit: 5 },
                            { $project: linkProjection }
                        ],
                        topLinks: [
                            { $sort: { clicks: -1, createdAt: -1 } },
                            { $limit: 5 },
                            { $project: linkProjection }
                        ]
                    }
                }
            ]);

            const summary = facetResult?.summary?.[0] || {};
            const computed = {
                stats: {
                    totalLinks: summary.totalLinks || 0,
                    totalClicks: summary.totalClicks || 0,
                    linksThisMonth: summary.linksThisMonth || 0,
                    clicksThisMonth: summary.clicksThisMonth || 0,
                },
                recentLinks: facetResult?.recentLinks || [],
                topLinks: facetResult?.topLinks || [],
            };

            await redisSet(cacheKey, applyJitter(60), computed).catch(() => {});
            return computed;
        });

        setPrivateRevalidateHeaders();
        res.json(payload);
    } catch (error) {
        next(error);
    }
};

// @desc    Get My Links
// @route   GET /api/url/my-links
// @access  Private
const getMyLinks = async (req, res, next) => {
    try {
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 10));
        const skip = (page - 1) * limit;

        const [urls, total] = await Promise.all([
            Url.find({ createdBy: req.user._id })
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            Url.countDocuments({ createdBy: req.user._id })
        ]);

        // Note: Banned users cannot reach this endpoint (blocked by authMiddleware)
        // So ownerBanned will always be false here. This field exists for consistency
        // with admin endpoint and future use if auth policy changes.
        const urlsWithBanStatus = urls.map(url => ({
            ...url,
            ownerBanned: false
        }));

        res.json({
            urls: urlsWithBanStatus,
            ownerBanned: false,
            page,
            pages: Math.ceil(total / limit),
            total,
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Delete Link
// @route   DELETE /api/url/:id
// @access  Private
const deleteUrl = async (req, res, next) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            res.status(400);
            throw new Error('Invalid URL ID');
        }

        const url = await Url.findById(req.params.id);

        if (!url) {
            res.status(404);
            throw new Error('URL not found');
        }

        if (!url.createdBy || url.createdBy.toString() !== req.user._id.toString()) {
            res.status(403);
            throw new Error('Not authorized to delete this link');
        }

        // Invalidate cache before deleting
        await invalidateCache(url.shortId);
        if (url.customAlias) {
            await invalidateCache(url.customAlias);
        }
        // Also clear the analytics and overview caches
        await invalidateAnalyticsCache(url._id);
        redisDel(`ls:overview:${req.user._id}`).catch(() => {});

        await url.deleteOne();

        // Decrement Active Count for logged-in users (atomic operation)
        // Hard limit (total created) is NEVER decremented
        // Uses aggregation pipeline to ensure count never goes below 0 in a single atomic operation
        if (req.user) {
            await User.findByIdAndUpdate(req.user._id, [{
                $set: {
                    'linkUsage.count': { $max: [0, { $subtract: ['$linkUsage.count', 1] }] }
                }
            }]);
        }

        res.json({ message: 'URL removed' });
    } catch (error) {
        next(error);
    }
};

// @desc    Check Alias Availability
// @route   GET /api/url/check-alias/:alias
// @access  Private (logged-in users only)
const checkAliasAvailability = async (req, res, next) => {
    try {
        const { alias } = req.params;
        const { excludeId } = req.query; // For edit mode - exclude current link

        // Validate alias format
        if (!alias || alias.length < 3) {
            return res.json({
                available: false,
                reason: 'Alias must be at least 3 characters'
            });
        }

        if (alias.length > 20) {
            return res.json({
                available: false,
                reason: 'Alias must be 20 characters or less'
            });
        }

        if (!/^[a-zA-Z0-9-_]+$/.test(alias)) {
            return res.json({
                available: false,
                reason: 'Only letters, numbers, hyphens and underscores allowed'
            });
        }

        // Check reserved words
        if (isReservedWord(alias)) {
            return res.json({
                available: false,
                reason: 'This alias is reserved'
            });
        }

        // Check if alias exists in database (excluding current link if editing)
        const query = {
            $or: [{ shortId: alias }, { customAlias: alias }]
        };

        if (excludeId) {
            if (!/^[0-9a-fA-F]{24}$/.test(excludeId)) {
                return res.status(400).json({ available: false, reason: 'Invalid excludeId format' });
            }
            query._id = { $ne: excludeId };
        }

        const existingUrl = await Url.findOne(query).select('_id').lean();

        if (existingUrl) {
            return res.json({
                available: false,
                reason: 'This alias is already taken'
            });
        }

        res.json({
            available: true,
            reason: null
        });
    } catch (error) {
        next(error);
    }
};

// Validation Schema for Update
const updateUrlSchema = z.object({
    // Security: Enforce HTTP/HTTPS to prevent javascript: XSS attacks
    originalUrl: z.string().refine(isValidUrl, { message: "Invalid URL format. Only HTTP and HTTPS URLs are allowed." }).optional(),
    customAlias: z.string().min(3).max(20).regex(/^[a-zA-Z0-9-_]+$/, "Alias must be alphanumeric").optional().or(z.literal('')).or(z.null()),
    title: z.string().optional(),
    // Link Expiration
    expiresIn: z.enum(['never', '1h', '24h', '7d', '30d']).optional(),
    expiresAt: z.string().datetime().optional().or(z.null()),
    removeExpiration: z.boolean().optional(),
    // Password Protection
    password: z.string().min(4, "Password must be at least 4 characters").max(100).optional().or(z.literal('')),
    removePassword: z.boolean().optional(),
    // Schedule Activation (Free feature)
    activeStartTime: z.string().datetime().optional().or(z.null()),
    removeActiveStartTime: z.boolean().optional(),
    // Time-Based Redirects (Pro/Business)
    timeRedirects: z.object({
        enabled: z.boolean().default(false),
        timezone: z.string().default('UTC'),
        rules: z.array(z.object({
            startTime: z.string().regex(/^\d{2}:\d{2}$/, "Time must be HH:MM format"),
            endTime: z.string().regex(/^\d{2}:\d{2}$/, "Time must be HH:MM format"),
            days: z.array(z.number().min(0).max(6)).default([]),
            destination: z.string().refine(isValidUrl, { message: "Invalid destination URL format. Only HTTP and HTTPS URLs are allowed." }),
            priority: z.number().default(0),
            label: z.string().optional()
        })).max(50, "Maximum 50 schedule rules allowed").default([]),
    }).optional(),
    // Device-Based Redirects (Pro/Business)
    deviceRedirects: z.object({
        enabled: z.boolean().default(false),
        rules: z.array(z.object({
            device: z.enum(['ios', 'android', 'mobile', 'desktop', 'tablet']),
            url: z.string().refine(isValidUrl, { message: "Invalid device redirect URL format. Only HTTP and HTTPS URLs are allowed." }),
            priority: z.number().default(0)
        })).max(50, "Maximum 50 device rules allowed").default([]),
    }).optional(),
});

// @desc    Update Link
// @route   PUT /api/url/:id
// @access  Private
const updateUrl = async (req, res, next) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            res.status(400);
            throw new Error('Invalid URL ID');
        }

        const url = await Url.findById(req.params.id);

        if (!url) {
            res.status(404);
            throw new Error('URL not found');
        }

        if (!url.createdBy || url.createdBy.toString() !== req.user._id.toString()) {
            res.status(403);
            throw new Error('Not authorized to update this link');
        }

        // Normalize URL if provided
        if (req.body.originalUrl && typeof req.body.originalUrl === 'string' && !/^https?:\/\//i.test(req.body.originalUrl)) {
            req.body.originalUrl = `https://${req.body.originalUrl}`;
        }

        // Normalize Device Redirect URLs for update
        if (req.body.deviceRedirects?.rules && Array.isArray(req.body.deviceRedirects.rules)) {
            req.body.deviceRedirects.rules.forEach(rule => {
                if (rule.url && typeof rule.url === 'string' && !/^https?:\/\//i.test(rule.url)) {
                    rule.url = `https://${rule.url}`;
                }
            });
        }

        // Normalize Time Redirect URLs for update
        if (req.body.timeRedirects?.rules && Array.isArray(req.body.timeRedirects.rules)) {
            req.body.timeRedirects.rules.forEach(rule => {
                if (rule.destination && typeof rule.destination === 'string' && !/^https?:\/\//i.test(rule.destination)) {
                    rule.destination = `https://${rule.destination}`;
                }
            });
        }
        
        const result = updateUrlSchema.safeParse(req.body);
        if (!result.success) {
            res.status(400);
            const errorMessage = result.error?.issues?.[0]?.message || 'Invalid request data';
            throw new Error(errorMessage);
        }

        const { originalUrl, customAlias, title, expiresIn, expiresAt, removeExpiration, password, removePassword } = result.data;

        // Build update object for atomic operation
        const updateFields = {};
        const unsetFields = {};
        
        // Handle custom alias changes
        if (customAlias !== undefined && customAlias !== null && customAlias !== '') {
            // Check feature access for custom alias
            if (!hasFeature(req.user, 'custom_alias')) {
                res.status(403);
                throw new Error(getUpgradeMessage('custom_alias'));
            }
            
            // Reserved words check
            if (isReservedWord(customAlias)) {
                res.status(400);
                throw new Error('This alias is reserved and cannot be used');
            }

            // Check if alias is taken (excluding current link)
            const aliasExists = await Url.findOne({
                $or: [{ shortId: customAlias }, { customAlias: customAlias }],
                _id: { $ne: url._id }
            }).select('_id').lean();
            if (aliasExists) {
                res.status(400);
                throw new Error('Alias already taken');
            }

            updateFields.customAlias = customAlias;
        } else if (customAlias === '' || customAlias === null) {
            // Remove custom alias - use $unset in the update
            unsetFields.customAlias = 1;
        }

        // Update other fields if provided
        if (originalUrl) {
            if (isCircularRedirect(originalUrl)) {
                res.status(400);
                throw new Error('You cannot shorten a URL that points to this service (Infinite Loop Prevention)');
            }
            updateFields.originalUrl = originalUrl;
            
            // Security: Reset safety status to trigger re-check
            // If we don't do this, a user could swap a safe URL for a malware one 
            // and keep the "safe" badge.
            updateFields.safetyStatus = 'pending';
            updateFields.safetyDetails = null;
        }

        if (title !== undefined) {
            updateFields.title = title || extractDomain(url.originalUrl) || 'Untitled Link';
        }

        // Handle expiration changes
        if (removeExpiration) {
            unsetFields.expiresAt = 1;
        } else if (expiresAt) {
            // Check feature access for expiration
            if (!hasFeature(req.user, 'link_expiration')) {
                res.status(403);
                throw new Error(getUpgradeMessage('link_expiration'));
            }
            const newExpiresAt = new Date(expiresAt);
            if (newExpiresAt <= new Date()) {
                res.status(400);
                throw new Error('Expiration date must be in the future');
            }
            updateFields.expiresAt = newExpiresAt;
        } else if (expiresIn) {
            // Check feature access for expiration
            if (!hasFeature(req.user, 'link_expiration')) {
                res.status(403);
                throw new Error(getUpgradeMessage('link_expiration'));
            }
            updateFields.expiresAt = calculateExpiresAt(expiresIn);
        }

        // Handle password changes
        if (removePassword) {
            updateFields.isPasswordProtected = false;
            unsetFields.passwordHash = 1;
        } else if (password && password.length >= 4) {
            // Check feature access for password protection
            if (!hasFeature(req.user, 'password_protection')) {
                res.status(403);
                throw new Error(getUpgradeMessage('password_protection'));
            }
            const salt = await bcrypt.genSalt(10);
            updateFields.passwordHash = await bcrypt.hash(password, salt);
            updateFields.isPasswordProtected = true;
        }

        // Handle device redirects (Pro/Business only)
        const { deviceRedirects, timeRedirects, activeStartTime, removeActiveStartTime } = result.data;
        if (deviceRedirects !== undefined) {
            if (deviceRedirects?.enabled) {
                // Check subscription tier AND status using hasFeature
                if (!hasFeature(req.user, 'device_targeting')) {
                    res.status(403);
                    throw new Error('Device targeting is a Pro/Business feature');
                }
                
                // Normalize and validate device redirect URLs
                const processedRules = deviceRedirects.rules.map(rule => ({
                    ...rule,
                    url: normalizeUrl(rule.url)
                }));
                
                // Check for circular redirects
                const circularUrls = processedRules.filter(rule => isCircularRedirect(rule.url));
                if (circularUrls.length > 0) {
                    res.status(400);
                    throw new Error('Device redirect URLs cannot point to this service (circular redirect)');
                }
                
                updateFields.deviceRedirects = {
                    ...deviceRedirects,
                    rules: processedRules
                };
            } else {
                // Device redirects disabled - just save as-is
                updateFields.deviceRedirects = deviceRedirects;
            }
            
            // Security: Reset safety status (new URLs might be malicious)
            updateFields.safetyStatus = 'pending';
            updateFields.safetyDetails = null;
        }

        // Handle activeStartTime (Schedule Activation - Free feature)
        if (removeActiveStartTime) {
            unsetFields.activeStartTime = 1;
        } else if (activeStartTime) {
            const newActiveStartTime = new Date(activeStartTime);
            if (newActiveStartTime <= new Date()) {
                res.status(400);
                throw new Error('Schedule activation time must be in the future');
            }
            updateFields.activeStartTime = newActiveStartTime;
        }

        // Handle Time-Based Redirects (Pro/Business only)
        if (timeRedirects !== undefined) {
            if (timeRedirects?.enabled) {
                // Check subscription tier AND status using hasFeature
                if (!hasFeature(req.user, 'time_redirects')) {
                    res.status(403);
                    throw new Error('Time routing is a Pro/Business feature');
                }
                
                // Normalize destination URLs
                const processedRules = timeRedirects.rules.map(rule => ({
                    ...rule,
                    destination: normalizeUrl(rule.destination)
                }));
                
                // Check for circular redirects
                const circularUrls = processedRules.filter(rule => isCircularRedirect(rule.destination));
                if (circularUrls.length > 0) {
                    res.status(400);
                    throw new Error('Time redirect URLs cannot point to this service (circular redirect)');
                }
                
                updateFields.timeRedirects = {
                    ...timeRedirects,
                    rules: processedRules
                };
            } else {
                // Time redirects disabled - just save as-is
                updateFields.timeRedirects = timeRedirects;
            }

            // Security: Reset safety status (new URLs might be malicious)
            updateFields.safetyStatus = 'pending';
            updateFields.safetyDetails = null;
        }

        // Build update operation
        const updateOperation = {};
        if (Object.keys(updateFields).length > 0) {
            updateOperation.$set = updateFields;
        }
        if (Object.keys(unsetFields).length > 0) {
            updateOperation.$unset = unsetFields;
        }

        // Atomic update to prevent race conditions
        let updatedUrl;
        try {
            updatedUrl = await Url.findByIdAndUpdate(
                url._id,
                updateOperation,
                { returnDocument: 'after' }
            );

            // Centralized Cache Invalidation: clear cache for both old and new aliases + user overview
            await invalidateCache(url.shortId);
            redisDel(`ls:overview:${req.user._id}`).catch(() => {});
            if (url.customAlias) await invalidateCache(url.customAlias);
            if (updatedUrl && updatedUrl.customAlias && updatedUrl.customAlias !== url.customAlias) {
                await invalidateCache(updatedUrl.customAlias);
                // Also ensure the new alias is in the Bloom Filter
                bloomAdd('urls', updatedUrl.customAlias).catch(() => {});
            }
        } catch (err) {
            // Handle race conditions where another pod creates the same custom alias at the exact same millisecond
            if (err.code === 11000 && err.keyPattern && err.keyPattern.customAlias) {
                res.status(400);
                throw new Error('This alias was just taken. Please choose another.', { cause: err });
            }
            throw err;
        }

        res.json(updatedUrl);

        // Post-Update: Trigger Safety Check if URL changed
        // We now check ALL fields (Original + Redirects) if ANY changed.
        // Simply checking everything is safer and easier than diffing.
        const shouldScan = originalUrl || deviceRedirects !== undefined || timeRedirects !== undefined;
        
        if (shouldScan) {
             (async () => {
                try {
                    const settings = await getSettings();
                    if (settings?.safeBrowsingAutoCheck && settings?.safeBrowsingEnabled) {
                        // Re-fetch updated document to get unified view
                        const fullDoc = await Url.findById(url._id);
                        if (!fullDoc) return;

                        const urlsToCheck = [fullDoc.originalUrl];
                        if (fullDoc.deviceRedirects?.enabled && fullDoc.deviceRedirects.rules) {
                            fullDoc.deviceRedirects.rules.forEach(r => { if (r.url) urlsToCheck.push(r.url); });
                        }
                        if (fullDoc.timeRedirects?.enabled && fullDoc.timeRedirects.rules) {
                            fullDoc.timeRedirects.rules.forEach(r => { if (r.destination) urlsToCheck.push(r.destination); });
                        }

                        const safetyResult = await checkUrlsSafety(urlsToCheck, { timeoutMs: 3000 });
                        
                        await Url.findByIdAndUpdate(url._id, {
                            safetyStatus: safetyResult.status,
                            safetyDetails: safetyResult.details,
                            lastCheckedAt: safetyResult.status === 'pending' ? undefined : new Date(),
                        });
                        await invalidateCache(url.shortId);
                        if (url.customAlias) await invalidateCache(url.customAlias);
                        if (updatedUrl?.customAlias && updatedUrl.customAlias !== url.customAlias) {
                            await invalidateCache(updatedUrl.customAlias);
                        }
                    } else {
                        await Url.findByIdAndUpdate(url._id, { safetyStatus: 'unchecked' });
                        await invalidateCache(url.shortId);
                        if (url.customAlias) await invalidateCache(url.customAlias);
                        if (updatedUrl?.customAlias && updatedUrl.customAlias !== url.customAlias) {
                            await invalidateCache(updatedUrl.customAlias);
                        }
                    }
                } catch (err) {
                    console.error('[SafeBrowsing] Update check failed:', err.message);
                }
            })();
        }
    } catch (error) {
        next(error);
    }
};

// @desc    Verify Password for Protected Link
// @route   POST /api/url/:shortId/verify-password
// @access  Public
const verifyLinkPassword = async (req, res, next) => {
    try {
        const { shortId } = req.params;
        const { password, preview } = req.body;

        if (!password) {
            res.status(400);
            throw new Error('Password is required');
        }

        // Find the link by shortId or customAlias, including passwordHash
        const url = await Url.findOne({
            $or: [{ shortId }, { customAlias: shortId }]
        }).select('+passwordHash').lean();

        if (!url) {
            res.status(404);
            throw new Error('Link not found');
        }

        if (!url.isPasswordProtected || !url.passwordHash) {
            res.status(400);
            throw new Error('This link is not password protected');
        }

        // Check if link is deactivated
        if (!url.isActive) {
            res.status(410);
            throw new Error('This link has been deactivated');
        }

        // Check if owner is banned and has links disabled on ban
        if (url.createdBy) {
            const ownerStatus = await User.findById(url.createdBy).select('isActive disableLinksOnBan').lean();
            if (ownerStatus && !ownerStatus.isActive && ownerStatus.disableLinksOnBan) {
                res.status(410);
                throw new Error('This link is no longer available');
            }
        }

        // Check if link is scheduled for future activation
        if (url.activeStartTime && !isLinkActive(url.activeStartTime)) {
            res.status(403);
            throw new Error('This link is not active yet');
        }

        // Check if link has expired
        if (url.expiresAt && new Date() > new Date(url.expiresAt)) {
            res.status(410);
            throw new Error('This link has expired');
        }

        // Check Safe Browsing malicious status (unless previewing safety page)
        if (!preview && isMaliciousStatus(url.safetyStatus)) {
            res.status(403);
            throw new Error('This link has been flagged as unsafe and blocked');
        }

        // Verify password
        const isMatch = await bcrypt.compare(password, url.passwordHash);

        if (!isMatch) {
            res.status(401);
            throw new Error('Incorrect password');
        }

        // Handle Preview Unlock: Return unlock token and cookie without incrementing clicks
        if (preview) {
            const token = getPreviewUnlockToken(url._id.toString(), url.passwordHash);
            const isProduction = process.env.NODE_ENV === 'production';
            const isCrossOriginFrontend = process.env.CROSS_ORIGIN_FRONTEND === 'true';

            res.cookie(`pwd_unlocked_${url.shortId}`, token, {
                maxAge: 15 * 60 * 1000,
                httpOnly: true,
                secure: isProduction || isCrossOriginFrontend,
                sameSite: isCrossOriginFrontend ? 'lax' : 'strict',
                path: '/',
            });

            return res.json({
                success: true,
                isPreview: true,
                token,
                shortId: url.shortId
            });
        }

        // Enforce owner's monthly click quota before serving redirect destination
        if (url.createdBy) {
            const usageCheck = await checkAndIncrementClickUsage(url.createdBy);
            if (!usageCheck.allowed) {
                return res.status(403).json({
                    message: 'This link has reached its monthly click limit.',
                    limitReached: true,
                });
            }
        }

        // Password correct (Redirect flow) - increment clicks and track visit
        queueClickIncrement(url._id.toString());

        // Check Time-Based Redirect first (Pro feature) with DB fallback on subscription cache miss
        let finalTargetUrl = null;
        if (url.timeRedirects?.enabled && url.createdBy) {
            let owner = await getSubscriptionCache(url.createdBy.toString());
            if (!owner) {
                const dbOwner = await User.findById(url.createdBy).select('subscription role').lean();
                if (dbOwner) {
                    owner = { subscription: dbOwner.subscription, role: dbOwner.role };
                    await setSubscriptionCache(url.createdBy.toString(), owner);
                }
            }
            if (owner && (owner.role === 'admin' || owner.role === 'master_admin' || hasFeature(owner, 'time_redirects'))) {
                const timeDestination = getTimeBasedDestination(url.timeRedirects);
                if (timeDestination) {
                    const matchedTimeRule = url.timeRedirects?.rules?.find(
                        (r) => r.destination === timeDestination
                    );
                    const timeMatchType = matchedTimeRule?.label?.trim()
                        || (matchedTimeRule?.startTime && matchedTimeRule?.endTime
                            ? `${matchedTimeRule.startTime}-${matchedTimeRule.endTime}`
                            : 'time_window');
                    finalTargetUrl = timeDestination;
                    trackVisit(url._id, req, {
                        deviceMatchType: 'time_redirect',
                        timeMatchType,
                        isPasswordUnlocked: true,
                        ownerId: url.createdBy || null,
                        destinationUrl: timeDestination,
                        isBot: false,
                    });
                }
            }
        }

        // If no time-based match, apply device-based redirect
        if (!finalTargetUrl) {
            const { targetUrl, deviceMatchType } = getDeviceRedirectUrl(url, req.headers['user-agent']);
            finalTargetUrl = targetUrl;
            trackVisit(url._id, req, {
                deviceMatchType,
                timeMatchType: null,
                isPasswordUnlocked: true,
                ownerId: url.createdBy || null,
                destinationUrl: targetUrl,
                isBot: false,
            });
        }

        // Return the final URL (time-based, device-specific, or original)
        res.json({
            success: true,
            originalUrl: finalTargetUrl,
            shortId: url.shortId
        });
    } catch (error) {
        next(error);
    }
};

export { getPublicConfig, createShortUrl, getOverviewStats, getMyLinks, deleteUrl, checkAliasAvailability, updateUrl, verifyLinkPassword, verifyTurnstileToken };
