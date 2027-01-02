import mongoose from 'mongoose';
import User from '../models/User.js';
import Url from '../models/Url.js';
import Analytics from '../models/Analytics.js';
import Settings from '../models/Settings.js';
import { getSettings as getGlobalSettings, invalidateSettings } from '../utils/getSettings.js';
import { redisDel, redisGet, redisSet } from '../config/redis.js';
import BanHistory from '../models/BanHistory.js';
import Appeal from '../models/Appeal.js';
import Feedback from '../models/Feedback.js';
import UsernameHistory from '../models/UsernameHistory.js';
import TrustedDevice from '../models/TrustedDevice.js';
import { getCacheStats, clearCache, invalidateMultiple, invalidateSubscriptionCache } from '../services/cacheService.js';
import { terminateAllUserSessions } from '../utils/sessionHelper.js';
import sendEmail from '../utils/sendEmail.js';
import { suspensionEmail, reactivationEmail, appealDecisionEmail, testEmail } from '../utils/emailTemplates.js';
import { escapeRegex } from '../utils/regexUtils.js';
import { generateUserIdentity } from '../services/idService.js';
import { scanPendingLinks, scanUncheckedLinks } from '../services/safeBrowsingService.js';
import logger from '../utils/logger.js';
import { getUserIP } from '../middleware/strictProxyGate.js';
import { listJailedIPs, releaseIP, manualJailIP } from '../services/restrictedZoneService.js';
import { formatPreferredIP } from '../utils/ipUtils.js';
import ipaddr from 'ipaddr.js';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const packageJsonPath = path.join(__dirname, '..', 'package.json');
let appVersion = 'Unknown';
try {
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
    appVersion = packageJson.version;
} catch (error) {
    logger.error('[Admin] Failed to load app version from package.json:', error.message);
}

// Helper function to calculate ban expiry date
const calculateBanExpiry = (duration) => {
    if (!duration || duration === 'permanent') return null;

    const now = new Date();
    switch (duration) {
        case '1h':
            return new Date(now.getTime() + 60 * 60 * 1000);
        case '24h':
            return new Date(now.getTime() + 24 * 60 * 60 * 1000);
        case '7d':
            return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        case '30d':
            return new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
        default:
            return null;
    }
};

// Helper function to send ban/unban notification email
const sendBanNotificationEmail = async (user, isBanned, reason, bannedUntil) => {
    try {
        const settings = await getGlobalSettings();
        if (!settings?.emailConfigured) {
            logger.debug('[Admin] Email not configured, skipping ban notification');
            return;
        }

        let emailContent;
        if (isBanned) {
            emailContent = suspensionEmail(user, reason, bannedUntil);
        } else {
            emailContent = reactivationEmail(user);
        }

        await sendEmail({
            email: user.email,
            subject: emailContent.subject,
            message: emailContent.html
        });
    } catch (error) {
        logger.error('[Admin] Failed to send ban notification email:', error.message);
    }
};

// @desc    Get system stats
// @route   GET /api/admin/stats
// @access  Admin
export const getSystemStats = async (req, res, next) => {
    try {
        const STATS_CACHE_KEY = 'ls:admin:stats';
        const STATS_TTL = 300; // 5 minutes

        const cached = await redisGet(STATS_CACHE_KEY);

        let totalUsers, totalUrls, totalClicks;
        if (cached) {
            ({ totalUsers, totalUrls, totalClicks } = cached);
        } else {
            [totalUsers, totalUrls, totalClicks] = await Promise.all([
                User.countDocuments(),           // Accurate count for users
                Url.estimatedDocumentCount(),    // Fast estimate for large collection
                Analytics.estimatedDocumentCount() // Fast estimate for very large collection
            ]);
            // Cache only aggregate counts (recentUsers always freshly fetched)
            await redisSet(STATS_CACHE_KEY, STATS_TTL, { totalUsers, totalUrls, totalClicks });
        }

        // Recent users always freshly fetched — admins need to see the latest signups
        const recentUsers = await User.find()
            .sort({ createdAt: -1 })
            .limit(5)
            .select('-password -passwordHash -refreshTokens -otp -otpExpires -verificationToken -verificationTokenExpires -resetPasswordToken -resetPasswordExpires -resetPasswordOtp -resetPasswordOtpExpires')
            .lean();

        // Get cache stats
        const cacheStats = getCacheStats();

        res.json({
            totalUsers,
            totalUrls,
            totalClicks,
            recentUsers,
            cacheStats
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Get all users (paginated, searchable)
// @route   GET /api/admin/users
// @access  Admin
export const getAllUsers = async (req, res, next) => {
    try {
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
        const search = req.query.search || '';
        const skip = (page - 1) * limit;

        const matchStage = {};
        
        // Validate role and tier to prevent NoSQL injection
        const allowedRoles = ['user', 'admin', 'moderator'];
        const allowedTiers = ['free', 'pro', 'business', 'paid'];
        
        const rawRole = req.query.role;
        const rawTier = req.query.tier;
        
        const role = (typeof rawRole === 'string' && allowedRoles.includes(rawRole.toLowerCase().trim())) 
            ? rawRole.toLowerCase().trim() 
            : null;
        const tier = (typeof rawTier === 'string' && allowedTiers.includes(rawTier.toLowerCase().trim())) 
            ? rawTier.toLowerCase().trim() 
            : null;

        // Search logic - Use $text for indexed search, fallback to $regex
        if (search && search.trim().length > 0) {
            // Use text index for efficient search
            matchStage.$text = { $search: search.trim() };
        }

        // Role filtering (validated)
        if (role && role !== 'all') {
            matchStage.role = role;
        }

        // Tier filtering (validated)
        if (tier && tier !== 'all') {
            if (tier === 'paid') {
                matchStage['subscription.tier'] = { $in: ['pro', 'business'] };
            } else {
                matchStage['subscription.tier'] = tier;
            }
        }

        // Use aggregation with $facet for single-query pagination (optimized)
        // Use concurrent queries instead of $facet to avoid "pipeline not supported" errors
        // (Consistent with adminSubscriptionController and adminLinkController fixes)
        
        const [usersResult, total] = await Promise.all([
            User.aggregate([
                { $match: matchStage },
                // Add text score if searching
                ...(search ? [{ $addFields: { searchScore: { $meta: 'textScore' } } }] : []),
                // Sort by text score if searching, otherwise by createdAt
                { $sort: search ? { searchScore: -1, createdAt: -1 } : { createdAt: -1 } },
                { $skip: skip },
                { $limit: limit },
                // Exclude all sensitive auth/token fields
                {
                    $project: {
                        password: 0,
                        passwordHash: 0,
                        refreshTokens: 0,
                        otp: 0,
                        otpExpires: 0,
                        verificationToken: 0,
                        verificationTokenExpires: 0,
                        resetPasswordToken: 0,
                        resetPasswordExpires: 0,
                        resetPasswordOtp: 0,
                        resetPasswordOtpExpires: 0,
                        searchScore: 0
                    }
                }
            ]),
            User.countDocuments(matchStage)
        ]);

        res.json({
            users: usersResult,
            total,
            page,
            pages: Math.ceil(total / limit)
        });
    } catch (error) {
        // Fallback to regex search if text index doesn't exist
        if (error.code === 27 || error.message?.includes('text index')) {
            return getAllUsersFallback(req, res, next);
        }
        next(error);
    }
};

// Fallback function if text index is not available
const getAllUsersFallback = async (req, res, next) => {
    try {
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
        const search = req.query.search || '';
        const skip = (page - 1) * limit;

        const query = {};
        
        const allowedRoles = ['user', 'admin', 'moderator'];
        const allowedTiers = ['free', 'pro', 'business', 'paid'];
        
        const rawRole = req.query.role;
        const rawTier = req.query.tier;
        
        const role = (typeof rawRole === 'string' && allowedRoles.includes(rawRole.toLowerCase().trim())) 
            ? rawRole.toLowerCase().trim() 
            : null;
        const tier = (typeof rawTier === 'string' && allowedTiers.includes(rawTier.toLowerCase().trim())) 
            ? rawTier.toLowerCase().trim() 
            : null;

        if (search) {
            const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            query.$or = [
                { email: { $regex: escapedSearch, $options: 'i' } },
                { firstName: { $regex: escapedSearch, $options: 'i' } },
                { lastName: { $regex: escapedSearch, $options: 'i' } },
                { username: { $regex: escapedSearch, $options: 'i' } }
            ];
        }

        if (role && role !== 'all') {
            query.role = role;
        }

        if (tier && tier !== 'all') {
            if (tier === 'paid') {
                query['subscription.tier'] = { $in: ['pro', 'business'] };
            } else {
                query['subscription.tier'] = tier;
            }
        }

        // Use proper DB sort with new index in parallel
        const [users, total] = await Promise.all([
            User.find(query)
                .select('-password -passwordHash -refreshTokens -otp -otpExpires -verificationToken -verificationTokenExpires -resetPasswordToken -resetPasswordExpires -resetPasswordOtp -resetPasswordOtpExpires')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            User.countDocuments(query)
        ]);

        res.json({
            users,
            total,
            page,
            pages: Math.ceil(total / limit)
        });
    } catch (error) {
        next(error);
    }
};


// @desc    Update user status (Ban/Unban)
// @route   PATCH /api/admin/users/:id/status
// @access  Admin
export const updateUserStatus = async (req, res, next) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.userId)) {
            return res.status(400).json({ message: 'Invalid user ID format' });
        }
        const { reason, disableLinks, reenableLinks, duration } = req.body || {};
        let banReason = reason;
        const user = await User.findById(req.params.userId);

        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        // Prevent banning self
        if (user._id.toString() === req.user.id) {
            return res.status(400).json({ message: 'Cannot ban your own admin account' });
        }

        // Prevent admin-to-admin bans (admin must be active to be protected)
        if (user.role === 'admin' && user.isActive) {
            // User is active and is an admin, we're trying to ban them
            return res.status(400).json({ message: 'Cannot ban another admin. Demote them first.' });
        }

        const newIsActive = !user.isActive;

        let bannedUntil = null;

        if (!newIsActive) {
            // Banning user - use atomic operation
            bannedUntil = calculateBanExpiry(duration);
            if (req.user.role === 'master_admin') {
                // Master Admin doesn't exist in User table, so we can't link ID
                banReason = `[Master Admin] ${banReason}`;
            }

            await User.findByIdAndUpdate(
                user._id,
                {
                    $set: {
                        isActive: false,
                        bannedAt: new Date(),
                        bannedReason: banReason,
                        bannedBy: req.user.role === 'master_admin' ? null : req.user.id,
                        bannedUntil: bannedUntil,
                        ...(typeof disableLinks === 'boolean' && { disableLinksOnBan: disableLinks }),
                        refreshTokens: [] // Invalidate all tokens
                    }
                }
            );
            // Revoke all active sessions and trusted biometric devices on ban
            await Promise.all([
                terminateAllUserSessions(user._id).catch(() => {}),
                TrustedDevice.updateMany(
                    { userId: user._id, isActive: true },
                    {
                        $set: {
                            isActive: false,
                            revokedAt: new Date(),
                            revokedBy: req.user.role === 'master_admin' ? null : req.user._id,
                        }
                    }
                ).catch(() => {}),
                invalidateSubscriptionCache(user._id).catch(() => {}),
            ]);

            // Invalidate auth user cache, usage cache, public bio cache, and tester authorization/mock_sub caches
            const userEmail = user.email ? user.email.toLowerCase().trim() : null;
            await redisDel(
                `ls:user:${user._id}`,
                `ls:usage:${user._id}`,
                `ls:bio:${user.username?.toLowerCase()}`,
                ...(userEmail ? [`ls:tester:${userEmail}`, `ls:tester:mock_sub:${userEmail}`] : [])
            );

            // Log ban history
            await BanHistory.create({
                userId: user._id,
                userInternalId: user.internalId,
                action: duration && duration !== 'permanent' ? 'ban' : 'ban',
                reason: banReason,
                duration: duration || 'permanent',
                bannedUntil,
                linksAffected: disableLinks || false,
                performedBy: req.user.role === 'master_admin' ? null : req.user.id,
                ipAddress: getUserIP(req)
            });

            // Send ban notification email (pass user object for email data)
            sendBanNotificationEmail(user, true, reason, bannedUntil);
        } else {
            // Unbanning user - use atomic operation
            const updateOps = {
                $set: { isActive: true },
                $unset: { bannedAt: 1, bannedReason: 1, bannedUntil: 1, bannedBy: 1 }
            };
            
            if (reenableLinks === true) {
                updateOps.$set.disableLinksOnBan = false;
            }
            
            await User.findByIdAndUpdate(user._id, updateOps);
            // Revoke all active sessions and trusted biometric devices on ban
            await Promise.all([
                terminateAllUserSessions(user._id).catch(() => {}),
                TrustedDevice.updateMany(
                    { userId: user._id, isActive: true },
                    {
                        $set: {
                            isActive: false,
                            revokedAt: new Date(),
                            revokedBy: req.user.role === 'master_admin' ? null : req.user._id,
                        }
                    }
                ).catch(() => {}),
                invalidateSubscriptionCache(user._id).catch(() => {}),
            ]);

            // Invalidate auth user cache, usage cache, public bio cache, and tester authorization/mock_sub caches
            const userEmail = user.email ? user.email.toLowerCase().trim() : null;
            await redisDel(
                `ls:user:${user._id}`,
                `ls:usage:${user._id}`,
                `ls:bio:${user.username?.toLowerCase()}`,
                ...(userEmail ? [`ls:tester:${userEmail}`, `ls:tester:mock_sub:${userEmail}`] : [])
            );

            // Log unban history
            await BanHistory.create({
                userId: user._id,
                userInternalId: user.internalId,
                action: 'unban',
                reason: 'Manually unbanned by administrator',
                linksAffected: reenableLinks || false,
                performedBy: req.user.role === 'master_admin' ? null : req.user.id,
                ipAddress: getUserIP(req)
            });

            // Send unban notification email
            sendBanNotificationEmail(user, false);
        }

        // Update local user object for response (refetch to get latest state)
        const updatedUser = await User.findById(user._id);

        // Invalidate cache for all user's links when ban status changes
        // This ensures redirects reflect the new ban status immediately
        // Include both shortId and customAlias for complete cache invalidation
        // Invalidate cache for all user's links when ban status changes
        // Use cursor to batch invalidations and prevent memory overflow
        const cursor = Url.find({ createdBy: user._id })
            .select('shortId customAlias')
            .cursor();

        let batchIds = [];
        const BATCH_SIZE = 500;

        for (let doc = await cursor.next(); doc != null; doc = await cursor.next()) {
            batchIds.push(doc.shortId);
            if (doc.customAlias) {
                batchIds.push(doc.customAlias);
            }

            if (batchIds.length >= BATCH_SIZE) {
                await invalidateMultiple(batchIds);
                batchIds = [];
            }
        }

        if (batchIds.length > 0) {
            await invalidateMultiple(batchIds);
        }

        res.json({
            message: `User ${updatedUser.isActive ? 'activated' : 'banned'}${bannedUntil ? ` until ${bannedUntil.toLocaleString()}` : ''}`,
            user: {
                _id: updatedUser._id,
                email: updatedUser.email,
                firstName: updatedUser.firstName,
                lastName: updatedUser.lastName,
                role: updatedUser.role,
                isActive: updatedUser.isActive,
                bannedAt: updatedUser.bannedAt,
                bannedReason: updatedUser.bannedReason,
                bannedUntil: updatedUser.bannedUntil,
                disableLinksOnBan: updatedUser.disableLinksOnBan,
                createdAt: updatedUser.createdAt
            }
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Force logout all active sessions for a target user
// @route   POST /api/admin/users/:userId/force-logout
// @access  Admin (Master Admin required for admin targets)
export const forceLogoutUser = async (req, res, next) => {
    try {
        const { userId } = req.params;
        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(400).json({ message: 'Invalid user ID format' });
        }

        const user = await User.findById(userId).select('_id email role username').lean();
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        // Only master_admin may force-logout admin or master_admin accounts
        if ((user.role === 'admin' || user.role === 'master_admin') && req.user.role !== 'master_admin') {
            return res.status(403).json({ message: 'Only master admins can force-logout admin accounts' });
        }

        const terminatedCount = await terminateAllUserSessions(user._id);
        await redisDel(`ls:user:${user._id}`).catch(() => {});

        logger.info(`[Admin] ${req.user.email || req.user._id} force-logged out user ${user._id} (${terminatedCount} session(s) terminated)`);

        res.json({
            message: `Terminated ${terminatedCount} active session(s) for user`,
            terminatedCount,
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Update user role (Promote/Demote)
// @route   PATCH /api/admin/users/:id/role
// @access  Admin
export const updateUserRole = async (req, res, next) => {
    try {
        const { role: newRole } = req.body;
        
        if (!newRole || !['user', 'admin'].includes(newRole)) {
             return res.status(400).json({ message: 'Invalid or missing role in request body' });
        }

        if (!mongoose.Types.ObjectId.isValid(req.params.userId)) {
            return res.status(400).json({ message: 'Invalid user ID format' });
        }

        const user = await User.findById(req.params.userId);

        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        // Prevent changing own role
        if (user._id.toString() === req.user.id) {
            return res.status(400).json({ message: 'Cannot change your own role' });
        }

        // Only master_admin can demote an admin
        if (user.role === 'admin' && req.user.role !== 'master_admin') {
            return res.status(403).json({ message: 'Only master admins can demote other admins' });
        }

        const updatedUser = await User.findByIdAndUpdate(
            user._id,
            { $set: { role: newRole } },
            { returnDocument: 'after' }
        );
        if (updatedUser) {
            const userEmail = updatedUser.email ? updatedUser.email.toLowerCase().trim() : null;
            await redisDel(
                `ls:user:${updatedUser._id}`,
                ...(userEmail ? [`ls:tester:${userEmail}`, `ls:tester:mock_sub:${userEmail}`] : [])
            );
        }

        res.json({
            message: `User ${newRole === 'admin' ? 'promoted to admin' : 'demoted to user'}`,
            user: {
                _id: updatedUser._id,
                email: updatedUser.email,
                role: updatedUser.role,
                isActive: updatedUser.isActive,
                createdAt: updatedUser.createdAt
            }
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Delete user
// @route   DELETE /api/admin/users/:id
// @access  Admin
export const deleteUser = async (req, res, next) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.userId)) {
            return res.status(400).json({ message: 'Invalid user ID format' });
        }
        const user = await User.findById(req.params.userId);

        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        // Prevent deleting self
        if (user._id.toString() === req.user.id) {
            return res.status(400).json({ message: 'Cannot delete your own admin account' });
        }

        // Cancel Lemon Squeezy subscription if exists
        if (user.subscription?.subscriptionId && process.env.LEMONSQUEEZY_API_KEY) {
            try {
                const axios = (await import('axios')).default;
                await axios.delete(
                    `https://api.lemonsqueezy.com/v1/subscriptions/${user.subscription.subscriptionId}`,
                    {
                        timeout: 10000,
                        headers: {
                            'Accept': 'application/vnd.api+json',
                            'Authorization': `Bearer ${process.env.LEMONSQUEEZY_API_KEY}`
                        }
                    }
                );
                logger.info(`[Delete User] Cancelled LS subscription for ${user.snapId}`);
            } catch (lsError) {
                // Log but don't block deletion - subscription may already be cancelled
                logger.warn(`[Delete User] Failed to cancel LS subscription: ${lsError.message}`);
            }
        }

        // Efficiently delete analytics using cursor batching
        // This prevents loading all 100k+ URL IDs into memory at once
        const urlCursor = Url.find({ createdBy: user._id }).select('_id').cursor();
        let urlIdsBatch = [];
        const BATCH_SIZE = 500;

        for (let doc = await urlCursor.next(); doc != null; doc = await urlCursor.next()) {
            urlIdsBatch.push(doc._id);

            if (urlIdsBatch.length >= BATCH_SIZE) {
                await Analytics.deleteMany({ urlId: { $in: urlIdsBatch } });
                urlIdsBatch = [];
            }
        }

        // Delete remaining batch
        if (urlIdsBatch.length > 0) {
            await Analytics.deleteMany({ urlId: { $in: urlIdsBatch } });
        }

        // Delete all URLs and revoke sessions, trusted devices, appeals & ban history
        const userEmail = user.email ? user.email.toLowerCase().trim() : null;
        await Promise.all([
            Url.deleteMany({ createdBy: user._id }),
            terminateAllUserSessions(user._id).catch(() => {}),
            TrustedDevice.deleteMany({ userId: user._id }).catch(() => {}),
            Appeal.deleteMany({ userId: user._id }).catch(() => {}),
            BanHistory.deleteMany({ userId: user._id }).catch(() => {}),
        ]);

        // Delete the user and purge all associated Redis caches
        await User.findByIdAndDelete(req.params.userId);
        await Promise.all([
            invalidateSubscriptionCache(req.params.userId).catch(() => {}),
            redisDel(
                `ls:user:${req.params.userId}`,
                `ls:usage:${req.params.userId}`,
                `ls:bio:${user.username?.toLowerCase()}`,
                ...(userEmail ? [`ls:tester:${userEmail}`, `ls:tester:mock_sub:${userEmail}`] : [])
            ),
        ]);

        res.json({ message: 'User and associated data removed' });
    } catch (error) {
        next(error);
    }
};

const formatSettingsResponse = (settings) => {
    const settingsObj = typeof settings.toObject === 'function' ? settings.toObject() : { ...settings };
    settingsObj.emailPassword = settings.emailPassword ? '••••••••' : '';
    settingsObj.turnstileAnonEnabled = Boolean(settingsObj.turnstileAnonEnabled);
    settingsObj.turnstileSecretConfigured = Boolean(process.env.TURNSTILE_SECRET_KEY?.trim());
    settingsObj.turnstileSiteKeyConfigured = Boolean(process.env.TURNSTILE_SITE_KEY?.trim());
    settingsObj.clientCacheEpoch = Number(settingsObj.clientCacheEpoch) || 1;
    settingsObj.clientCacheEpochUpdatedAt = settingsObj.clientCacheEpochUpdatedAt || null;
    return settingsObj;
};

// @desc    Get system settings
// @route   GET /api/admin/settings
// @access  Admin
export const getSettings = async (req, res, next) => {
    try {
        let settings = await getGlobalSettings();
        if (!settings) {
            settings = await Settings.create({});
        }

        res.json(formatSettingsResponse(settings));
    } catch (error) {
        next(error);
    }
};

// @desc    Update system settings
// @route   PATCH /api/admin/settings
// @access  Admin
export const updateSettings = async (req, res, next) => {
    try {
        logger.debug('[updateSettings] Request received:', JSON.stringify(req.body, null, 2));

        // Use findOne to get the raw Mongoose document so we can call .save()
        let settings = await Settings.findOne();
        if (!settings) {
            settings = await Settings.create({});
        }

        const {
            emailPassword,
            smtpHost,
            smtpPort,
            smtpSecure,
            safeBrowsingEnabled,
            safeBrowsingAutoCheck,
            emailProvider,
            emailUsername,
            requireEmailVerification,
            turnstileAnonEnabled,
        } = req.body;

        if (turnstileAnonEnabled !== undefined) {
            if (typeof turnstileAnonEnabled !== 'boolean') {
                return res.status(400).json({ message: 'turnstileAnonEnabled must be a boolean' });
            }
            if (
                turnstileAnonEnabled === true &&
                (!process.env.TURNSTILE_SECRET_KEY?.trim() || !process.env.TURNSTILE_SITE_KEY?.trim())
            ) {
                return res.status(400).json({
                    message: 'Configure TURNSTILE_SECRET_KEY and TURNSTILE_SITE_KEY on the server before enabling Turnstile.',
                });
            }
            settings.turnstileAnonEnabled = turnstileAnonEnabled;
        }

        if (requireEmailVerification !== undefined) {
            settings.requireEmailVerification = requireEmailVerification;
        }

        if (safeBrowsingEnabled !== undefined) {
            settings.safeBrowsingEnabled = safeBrowsingEnabled;
        }

        if (safeBrowsingAutoCheck !== undefined) {
             settings.safeBrowsingAutoCheck = safeBrowsingAutoCheck;
        }

        if (emailProvider !== undefined) {
            settings.emailProvider = emailProvider;
        }

        if (emailUsername !== undefined) {
            settings.emailUsername = emailUsername;
        }

        // Only update password if a new one is provided (not the masked version)
        if (emailPassword && emailPassword !== '••••••••') {
            settings.emailPassword = emailPassword;
        }

        // Custom SMTP settings
        if (smtpHost !== undefined) {
            settings.smtpHost = smtpHost;
        }

        if (smtpPort !== undefined) {
            settings.smtpPort = smtpPort;
        }

        if (smtpSecure !== undefined) {
            settings.smtpSecure = smtpSecure;
        }

        logger.debug('[updateSettings] Saving settings...');
        await settings.save();
        await invalidateSettings();
        logger.debug('[updateSettings] Settings saved successfully!');

        res.json(formatSettingsResponse(settings));
    } catch (error) {
        next(error);
    }
};

// @desc    Force all clients (browsers & PWAs) to renew Service Worker and clear Cache Storage
// @route   POST /api/admin/settings/force-cache-renew
// @access  Admin
export const forceRenewClientCache = async (req, res, next) => {
    try {
        const now = new Date();
        let updated = await Settings.findOneAndUpdate(
            {},
            {
                $inc: { clientCacheEpoch: 1 },
                $set: { clientCacheEpochUpdatedAt: now },
            },
            { new: true }
        );

        // Empty DB fallback (avoids MongoDB Error 40 from $inc + setDefaultsOnInsert)
        if (!updated) {
            updated = await Settings.create({
                clientCacheEpoch: 2,
                clientCacheEpochUpdatedAt: now,
            });
        }

        await invalidateSettings();

        logger.info(
            `[Admin] Remote client cache renewal triggered by ${req.user?.email || req.user?._id || 'admin'} — epoch=${updated.clientCacheEpoch}`
        );

        res.json({
            message: `Client cache renewal broadcasted (Epoch #${updated.clientCacheEpoch})`,
            clientCacheEpoch: Number(updated.clientCacheEpoch) || 1,
            clientCacheEpochUpdatedAt: updated.clientCacheEpochUpdatedAt || now,
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Test email configuration
// @route   POST /api/admin/settings/test-email
// @access  Admin
export const testEmailConfiguration = async (req, res, next) => {
    try {
        const { email } = req.body;

        if (!email) {
            return res.status(400).json({ message: 'Please provide an email address to test' });
        }

        const settings = await getGlobalSettings();

        if (!settings || !settings.emailConfigured) {
            return res.status(400).json({ message: 'Email is not configured yet' });
        }

        const sendEmailUtil = (await import('../utils/sendEmail.js')).default;
        const emailContent = testEmail();

        await sendEmailUtil({
            email,
            subject: emailContent.subject,
            message: emailContent.html,
        });

        res.json({ message: 'Test email sent successfully!' });
    } catch (error) {
        next(error);
    }
};

// @desc    Clear URL cache
// @route   POST /api/admin/cache/clear
// @access  Admin
export const clearUrlCache = async (req, res, next) => {
    try {
        await clearCache();
        res.json({ message: 'Cache cleared successfully', stats: getCacheStats() });
    } catch (error) {
        next(error);
    }
};

// @desc    Create a new user (admin created)
// @route   POST /api/admin/users
// @access  Admin
export const createUser = async (req, res, next) => {
    try {
        const { email, password, role, firstName, lastName, phone, company, website, username } = req.body;

        // Validate input
        if (!email || !password) {
            return res.status(400).json({ message: 'Email and password are required' });
        }

        // Validate role
        const validRoles = ['user', 'admin'];
        const userRole = validRoles.includes(role) ? role : 'user';

        // Check if user already exists by email
        const existingUser = await User.findOne({ email: email.toLowerCase() });
        if (existingUser) {
            return res.status(400).json({ message: 'User with this email already exists' });
        }

        // Handle username - either validate provided or generate
        let finalUsername;
        if (username) {
            // Validate provided username
            const usernameLower = username.toLowerCase().trim();
            
            if (usernameLower.length < 3 || usernameLower.length > 30) {
                return res.status(400).json({ message: 'Username must be 3-30 characters' });
            }
            
            if (!/^[a-z0-9_-]+$/.test(usernameLower)) {
                return res.status(400).json({ message: 'Username can only contain lowercase letters, numbers, underscores, and dashes' });
            }
            
            // Check reserved words (import at top of file)
            const { isReservedWord } = await import('../config/reservedWords.js');
            if (isReservedWord(usernameLower)) {
                return res.status(400).json({ message: 'This username is not available' });
            }
            
            // Check if username already exists
            const existingUsername = await User.findOne({ username: usernameLower });
            if (existingUsername) {
                return res.status(400).json({ message: 'Username is already taken' });
            }
            
            finalUsername = usernameLower;
        } else {
            // Auto-generate username from email (before @)
            const emailPrefix = email.toLowerCase().split('@')[0].replace(/[^a-z0-9_-]/g, '').slice(0, 20);
            let generatedUsername = emailPrefix;
            let counter = 1;
            
            // Ensure uniqueness
            while (await User.findOne({ username: generatedUsername })) {
                generatedUsername = `${emailPrefix}${counter}`;
                counter++;
                if (counter > 100) {
                    // Fallback to random suffix
                    generatedUsername = `${emailPrefix}${Date.now().toString(36)}`;
                    break;
                }
            }
            finalUsername = generatedUsername;
        }

        // Validate password strength
        if (password.length < 8) {
            return res.status(400).json({ message: 'Password must be at least 8 characters long' });
        }

        // Generate Elite ID based on role
        // generateEliteId is deprecated wrapper, using generateUserIdentity
        const isAdminRole = userRole === 'admin';
        const eliteIdData = await generateUserIdentity(isAdminRole);

        // Create user - password will be hashed by pre-save hook
        const user = await User.create({
            email: email.toLowerCase(),
            username: finalUsername,
            password,
            role: userRole,
            firstName,
            lastName,
            phone,
            company,
            website,
            isVerified: true, // Admin-created users are auto-verified
            isActive: true,
            // Identity system
            eliteId: eliteIdData.eliteId,
            snapId: eliteIdData.snapId,
            idTier: eliteIdData.idTier,
            idNumber: eliteIdData.idNumber,
        });

        // Invalidate global stats cache because a new user was created
        await redisDel('ls:admin:stats');

        // Return user without sensitive data
        res.status(201).json({
            _id: user._id,
            email: user.email,
            username: user.username,
            firstName: user.firstName,
            lastName: user.lastName,
            phone: user.phone,
            company: user.company,
            role: user.role,
            isVerified: user.isVerified,
            isActive: user.isActive,
            createdAt: user.createdAt
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Get ban history for a user
// @route   GET /api/admin/users/:id/ban-history
// @access  Admin
export const getUserBanHistory = async (req, res, next) => {
    try {
        const userId = req.params.userId;
        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(400).json({ message: 'Invalid user ID format' });
        }

        // Uses compound index { userId: 1, createdAt: -1 } for efficient sorting
        const history = await BanHistory.find({ userId })
            .populate('performedBy', 'email firstName lastName')
            .sort({ createdAt: -1 })
            .limit(50);

        res.json(history);
    } catch (error) {
        next(error);
    }
};

// @desc    Get appeals for a user
// @route   GET /api/admin/users/:id/appeals
// @access  Admin
export const getUserAppeals = async (req, res, next) => {
    try {
        const userId = req.params.userId;
        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(400).json({ message: 'Invalid user ID format' });
        }

        // Uses compound index { userId: 1, createdAt: -1 } for efficient sorting
        const appeals = await Appeal.find({ userId })
            .populate('reviewedBy', 'email firstName lastName')
            .sort({ createdAt: -1 });

        res.json(appeals);
    } catch (error) {
        next(error);
    }
};

// @desc    Get all pending appeals
// @route   GET /api/admin/appeals
// @access  Admin
export const getAllAppeals = async (req, res, next) => {
    try {
        // Validate status to prevent NoSQL injection
        const allowedStatuses = ['pending', 'approved', 'rejected'];
        const rawStatus = req.query.status;
        const status = (typeof rawStatus === 'string' && allowedStatuses.includes(rawStatus.toLowerCase().trim())) 
            ? rawStatus.toLowerCase().trim() 
            : null;
        const filter = status ? { status } : {};

        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
        const skip = (page - 1) * limit;

        // Uses compound index { status: 1, createdAt: -1 } for efficient sorting in parallel
        const [appeals, total] = await Promise.all([
            Appeal.find(filter)
                .populate('userId', 'email firstName lastName bannedAt bannedReason')
                .populate('reviewedBy', 'email firstName lastName')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            Appeal.countDocuments(filter)
        ]);

        res.json({
            appeals,
            total,
            page,
            pages: Math.ceil(total / limit)
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Respond to an appeal
// @route   PATCH /api/admin/appeals/:id
// @access  Admin
export const respondToAppeal = async (req, res, next) => {
    try {
        const { status, adminResponse, unbanUser } = req.body;

        if (!status || !['approved', 'rejected'].includes(status)) {
            return res.status(400).json({ message: 'Valid status (approved/rejected) is required' });
        }

        if (!mongoose.Types.ObjectId.isValid(req.params.appealId)) {
            return res.status(400).json({ message: 'Invalid appeal ID format' });
        }
        const appeal = await Appeal.findById(req.params.appealId);

        if (!appeal) {
            return res.status(404).json({ message: 'Appeal not found' });
        }

        if (appeal.status !== 'pending') {
            return res.status(400).json({ message: 'This appeal has already been reviewed' });
        }

        appeal.status = status;
        appeal.adminResponse = adminResponse || null;
        appeal.reviewedBy = req.user.id;
        appeal.reviewedAt = new Date();

        // Atomic update for appeal
        await Appeal.findByIdAndUpdate(appeal._id, {
            $set: {
                status: status,
                adminResponse: adminResponse || null,
                reviewedBy: req.user.role === 'master_admin' ? null : req.user.id,
                reviewedAt: new Date()
            }
        });

        // If approved and unbanUser is true, unban the user
        if (status === 'approved') {
            const user = await User.findById(appeal.userId);
            if (user && !user.isActive) {
                if (unbanUser) {
                    // Atomic unban operation
                    await User.findByIdAndUpdate(user._id, {
                        $set: { isActive: true, disableLinksOnBan: false },
                        $unset: { bannedAt: 1, bannedReason: 1, bannedUntil: 1, bannedBy: 1 }
                    });
                    const userEmail = user.email ? user.email.toLowerCase().trim() : null;
                    await redisDel(
                        `ls:user:${user._id}`,
                        `ls:bio:${user.username?.toLowerCase()}`,
                        ...(userEmail ? [`ls:tester:${userEmail}`, `ls:tester:mock_sub:${userEmail}`] : [])
                    );

                    // Log in ban history
                    await BanHistory.create({
                        userId: user._id,
                        userInternalId: user.internalId,
                        action: 'unban',
                        reason: `Appeal approved: ${adminResponse || 'No additional comments'}`,
                        linksAffected: true,
                        performedBy: req.user.role === 'master_admin' ? null : req.user.id,
                        ipAddress: getUserIP(req)
                    });

                    // Invalidate cache for user's links
                    const userUrls = await Url.find({ createdBy: user._id }).select('shortId customAlias');
                    if (userUrls.length > 0) {
                        const allIds = [];
                        userUrls.forEach(u => {
                            allIds.push(u.shortId);
                            if (u.customAlias) allIds.push(u.customAlias);
                        });
                        await invalidateMultiple(allIds);
                    }

                    // Send notification email
                    sendBanNotificationEmail(user, false);
                } else {
                    // Appeal approved but NOT unbanned immediately
                    // Mark user as "Unban Pending" using atomic update
                    await User.findByIdAndUpdate(user._id, {
                        $set: { bannedReason: `Appeal Approved - Unban Pending. ${adminResponse || ''}` }
                    });
                    await redisDel(`ls:user:${user._id}`);

                    // Log in ban history
                    await BanHistory.create({
                        userId: user._id,
                        userInternalId: user.internalId,
                        action: 'appeal_approved',
                        reason: `Appeal approved (Unban Pending): ${adminResponse || 'No additional comments'}`,
                        linksAffected: false,
                        performedBy: req.user.role === 'master_admin' ? null : req.user.id,
                        ipAddress: getUserIP(req)
                    });
                }
            }
        }

        // Send appeal decision email
        try {
            const settings = await getGlobalSettings();
            if (settings?.emailConfigured) {
                const user = await User.findById(appeal.userId);
                if (user) {
                    const emailContent = appealDecisionEmail(user, status, adminResponse, unbanUser);

                    await sendEmail({
                        email: user.email,
                        subject: emailContent.subject,
                        message: emailContent.html
                    });
                }
            }
        } catch (emailError) {
            logger.error('[Admin] Failed to send appeal decision email:', emailError.message);
        }

        const populatedAppeal = await Appeal.findById(appeal._id)
            .populate('userId', 'email firstName lastName')
            .populate('reviewedBy', 'email firstName lastName');

        res.json({
            message: `Appeal ${status}`,
            appeal: populatedAppeal
        });
    } catch (error) {
        next(error);
    }
};

// ============================================
// FEEDBACK MANAGEMENT
// ============================================

// Helper to escape regex special characters (prevents ReDoS attacks)
// Moved to utils/regexUtils.js

// @desc    Export feedback to CSV
// @route   GET /api/admin/feedback/export
// @access  Admin
export const exportFeedbackCSV = async (req, res, next) => {
    try {
        // Uses createdAt index for efficient sorting
        const feedback = await Feedback.find({ isDeleted: false })
            .populate('user', 'email username firstName lastName')
            .sort({ createdAt: -1 })
            .lean();

        // CSV Header
        const headers = ['ID', 'Type', 'Status', 'Priority', 'Title', 'Message', 'Votes', 'User Email', 'Category', 'Created At'];
        
        // Helper: neutralize CSV formula injection (CWE-1236) and properly quote every cell
        const safeCsvCell = (val) => {
            const raw = val == null ? '' : String(val);
            const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
            return `"${neutralized.replace(/"/g, '""')}"`;
        };

        // Transform data to CSV rows
        const rows = feedback.map(item => {
            const userEmail = item.email || item.user?.email || 'Anonymous';
            return [
                safeCsvCell(item._id),
                safeCsvCell(item.type),
                safeCsvCell(item.status),
                safeCsvCell(item.priority),
                safeCsvCell(item.title),
                safeCsvCell(item.message),
                safeCsvCell(item.voteCount),
                safeCsvCell(userEmail),
                safeCsvCell(item.category),
                safeCsvCell(new Date(item.createdAt).toISOString())
            ].join(',');
        });

        // Combine header and rows
        const csvString = [headers.join(','), ...rows].join('\n');

        // Set headers for download
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', `attachment; filename=feedback_export_${new Date().toISOString().split('T')[0]}.csv`);
        
        res.status(200).send(csvString);
    } catch (error) {
        next(error);
    }
};

// @desc    Get all feedback (paginated, filterable)
// @route   GET /api/admin/feedback
// @access  Admin
export const getAllFeedback = async (req, res, next) => {
    try {
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
        const skip = (page - 1) * limit;
        
        // Build filter (with input validation to prevent NoSQL injection)
        const filter = { isDeleted: false };
        
        // Validate and sanitize filter inputs - aligned with Feedback schema enums
        const allowedTypes = ['feature_request', 'bug_report', 'improvement', 'question', 'other', 'bug', 'feature'];
        const allowedStatuses = ['new', 'under_review', 'pending', 'reviewing', 'planned', 'in_progress', 'completed', 'declined', 'active', 'resolved'];
        const allowedPriorities = ['low', 'medium', 'high', 'critical'];
        
        const queryType = typeof req.query.type === 'string' ? req.query.type.toLowerCase().trim() : null;
        const queryStatus = typeof req.query.status === 'string' ? req.query.status.toLowerCase().trim() : null;
        const queryPriority = typeof req.query.priority === 'string' ? req.query.priority.toLowerCase().trim() : null;
        
        if (queryType && queryType !== 'all' && allowedTypes.includes(queryType)) {
            filter.type = queryType;
        }
        if (queryStatus && queryStatus !== 'all') {
            if (queryStatus === 'active') {
                filter.status = { $nin: ['completed', 'declined'] };
            } else if (queryStatus === 'resolved') {
                filter.status = { $in: ['completed', 'declined'] };
            } else if (allowedStatuses.includes(queryStatus)) {
                filter.status = queryStatus;
            }
        }
        if (queryPriority && queryPriority !== 'all' && allowedPriorities.includes(queryPriority)) {
            filter.priority = queryPriority;
        }
        if (req.query.search) {
            // Escape special regex characters to prevent ReDoS
            const searchRegex = new RegExp(escapeRegex(req.query.search), 'i');
            filter.$or = [
                { title: searchRegex },
                { message: searchRegex },
                { email: searchRegex }
            ];
        }
        
        // Sort options
        let sortOption = {};
        if (req.query.sort === 'votes') {
            sortOption = { voteCount: -1, createdAt: -1 };
        } else if (req.query.sort === 'oldest') {
            sortOption = { createdAt: 1 };
        } else {
            sortOption = { createdAt: -1 };
        }
        
        const [feedback, total] = await Promise.all([
            Feedback.find(filter)
                .populate('user', 'email username firstName lastName')
                .sort(sortOption)
                .skip(skip)
                .limit(limit)
                .lean(), // Optimization: Return plain JS objects
            Feedback.countDocuments(filter)
        ]);
        
        res.json({
            feedback,
            total,
            page,
            pages: Math.ceil(total / limit)
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Get feedback statistics
// @route   GET /api/admin/feedback/stats
// @access  Admin
export const getFeedbackStats = async (req, res, next) => {
    try {
        const [
            total,
            newCount,
            byType,
            byStatus,
            topVotedRaw
        ] = await Promise.all([
            Feedback.countDocuments({ isDeleted: false }),
            Feedback.countDocuments({ isDeleted: false, status: 'new' }),
            Feedback.aggregate([
                { $match: { isDeleted: false } },
                { $group: { _id: '$type', count: { $sum: 1 } } }
            ]),
            Feedback.aggregate([
                { $match: { isDeleted: false } },
                { $group: { _id: '$status', count: { $sum: 1 } } }
            ]),
            // Uses voteCount index for efficient sorting
            Feedback.find({ isDeleted: false })
                .sort({ voteCount: -1 })
                .limit(5)
                .select('title type voteCount status')
        ]);
        
        // topVotedRaw is now already sorted, just assign
        const topVoted = topVotedRaw;
        
        // Convert aggregation results to objects
        const typeStats = {};
        byType.forEach(t => { typeStats[t._id] = t.count; });
        
        const statusStats = {};
        byStatus.forEach(s => { statusStats[s._id] = s.count; });
        
        res.json({
            total,
            new: newCount,
            byType: typeStats,
            byStatus: statusStats,
            topVoted
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Update feedback (status, priority, notes)
// @route   PATCH /api/admin/feedback/:id
// @access  Admin
export const updateFeedback = async (req, res, next) => {
    try {
        // Validate ObjectId format
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ message: 'Invalid feedback ID' });
        }
        
        const { status, priority, adminNotes, category } = req.body;
        
        // Validate adminNotes length
        if (adminNotes && adminNotes.length > 5000) {
            return res.status(400).json({ message: 'Admin notes cannot exceed 5000 characters' });
        }
        
        const feedback = await Feedback.findById(req.params.id);
        
        if (!feedback || feedback.isDeleted) {
            return res.status(404).json({ message: 'Feedback not found' });
        }
        
        // Validate status if provided
        const validStatuses = ['new', 'under_review', 'planned', 'in_progress', 'completed', 'declined'];
        if (status && !validStatuses.includes(status)) {
            return res.status(400).json({ message: 'Invalid status' });
        }
        
        // Validate priority if provided
        const validPriorities = ['low', 'medium', 'high', 'critical'];
        if (priority && !validPriorities.includes(priority)) {
            return res.status(400).json({ message: 'Invalid priority' });
        }
        
        // Update fields if provided
        if (status) feedback.status = status;
        if (priority) feedback.priority = priority;
        if (adminNotes !== undefined) feedback.adminNotes = adminNotes;
        if (category) feedback.category = category;
        
        await feedback.save();
        
        // Populate user for response
        await feedback.populate('user', 'email username firstName lastName');
        
        res.json({
            message: 'Feedback updated',
            feedback
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Delete feedback (soft delete)
// @route   DELETE /api/admin/feedback/:id
// @access  Admin
export const deleteFeedback = async (req, res, next) => {
    try {
        // Validate ObjectId format
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ message: 'Invalid feedback ID' });
        }
        
        const feedback = await Feedback.findById(req.params.id);
        
        if (!feedback) {
            return res.status(404).json({ message: 'Feedback not found' });
        }
        
        // Soft delete
        feedback.isDeleted = true;
        await feedback.save();
        
        res.json({ message: 'Feedback deleted' });
    } catch (error) {
        next(error);
    }
};

// @desc    Get username history for a user
// @route   GET /api/admin/users/:userId/username-history
// @access  Admin
export const getUsernameHistory = async (req, res, next) => {
    try {
        const { userId } = req.params;
        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(400).json({ message: 'Invalid user ID format' });
        }

        // Verify user exists
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        // Uses compound index { userId: 1, changedAt: -1 } for efficient sorting
        const history = await UsernameHistory.find({ userId })
            .populate('changedBy', 'email firstName lastName')
            .sort({ changedAt: -1 })
            .limit(50)
            .lean();

        res.json({
            currentUsername: user.username,
            history
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Trigger Manual Safety Scan
// @route   POST /api/admin/safety/scan
// @access  Admin
export const triggerSafetyScan = async (req, res, next) => {
    try {
        const { type } = req.body; // 'pending' or 'unchecked'

        let result;
        if (type === 'pending') {
            result = await scanPendingLinks();
        } else if (type === 'unchecked') {
            result = await scanUncheckedLinks();
        } else {
             return res.status(400).json({ message: 'Invalid scan type. Use "pending" or "unchecked".' });
        }

        res.json({ 
            message: 'Scan completed', 
            details: result 
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Get system environment information
// @route   GET /api/admin/system-environment
// @access  Admin
export const getSystemEnvironment = async (req, res, next) => {
    try {
        const safeEnv = {};
        const sensitiveKeywords = [
            'SECRET', 'PASS', 'KEY', 'TOKEN', 'URI', 'URL', 'MONGO', 'REDIS', 
            'DB', 'AUTH', 'USER', 'SMTP', 'SALT', 'JWT', 'CRED'
        ];
        
        for (const [key, value] of Object.entries(process.env)) {
            const isSensitive = sensitiveKeywords.some(keyword => key.toUpperCase().includes(keyword));
            safeEnv[key] = isSensitive ? '[REDACTED]' : value;
        }

        const systemInfo = {
            kubernetes: {
                podName: process.env.K8S_POD_NAME || 'Not in Kubernetes',
                namespace: process.env.K8S_NAMESPACE || 'N/A',
                podUid: process.env.K8S_POD_UID || 'N/A',
                nodeName: process.env.K8S_NODE_NAME || 'N/A',
                serviceAccount: process.env.K8S_SERVICE_ACCOUNT || 'N/A',
                hostIp: process.env.K8S_HOST_IP || 'N/A',
                podIp: process.env.K8S_POD_IP || 'N/A',
            },
            hardwareAndOS: {
                hostname: os.hostname(),
                type: os.type(),
                platform: os.platform(),
                release: os.release(),
                arch: os.arch(),
                cpus: os.cpus().length,
                cpuModel: os.cpus()[0]?.model || 'Unknown',
                totalMemory: os.totalmem(),
                freeMemory: os.freemem(),
                loadAverage: os.loadavg(),
            },
            runtime: {
                nodeVersion: process.version,
                v8Version: process.versions.v8,
                uptime: process.uptime(),
                pid: process.pid,
                appVersion: appVersion,
            },
            environment: safeEnv
        };

        res.json(systemInfo);
    } catch (error) {
        next(error);
    }
};

/**
 * @desc Get all active jailed / restricted IPs
 * @route GET /api/admin/security/jailed-ips
 * @access Admin
 */
export const getJailedIPs = async (req, res, next) => {
    try {
        const jailed = await listJailedIPs();
        res.json({
            success: true,
            count: jailed.length,
            jailedIPs: jailed,
        });
    } catch (error) {
        next(error);
    }
};

/**
 * @desc Unjail an IP address
 * @route POST /api/admin/security/unjail-ip
 * @access Admin
 */
export const unjailIP = async (req, res, next) => {
    try {
        const { ip } = req.body;
        if (!ip || typeof ip !== 'string' || !ipaddr.isValid(ip.trim().replace(/^::ffff:/, ''))) {
            return res.status(400).json({ error: 'Valid IP address is required' });
        }
        const cleanIp = formatPreferredIP(ip);
        const result = await releaseIP(cleanIp);
        if (!result.success) {
            return res.status(400).json({ error: 'Failed to release IP address' });
        }
        res.json({
            success: true,
            message: `IP ${cleanIp} successfully released from restricted zone.`,
            result,
        });
    } catch (error) {
        next(error);
    }
};

/**
 * @desc Manually jail / block an IP address
 * @route POST /api/admin/security/jail-ip
 * @access Admin
 */
export const manualJailIPHandler = async (req, res, next) => {
    try {
        const { ip, durationSeconds = 86400, reason = 'admin_manual_ban', status = 'blocked' } = req.body;
        if (!ip || typeof ip !== 'string' || !ipaddr.isValid(ip.trim().replace(/^::ffff:/, ''))) {
            return res.status(400).json({ error: 'Valid IP address is required' });
        }

        const validStatuses = ['restricted', 'quarantine', 'blocked'];
        const normalizedStatus = String(status || 'blocked').toLowerCase();
        if (!validStatuses.includes(normalizedStatus)) {
            return res.status(400).json({ error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` });
        }

        const parsedDuration = Number(durationSeconds);
        if (isNaN(parsedDuration) || parsedDuration < 60 || parsedDuration > 2592000) {
            return res.status(400).json({ error: 'durationSeconds must be between 60 and 2,592,000 (30 days)' });
        }

        const clampedDuration = Math.min(Math.max(60, Math.floor(parsedDuration)), 2592000);
        const cleanIp = formatPreferredIP(ip);
        const currentIp = getUserIP(req);
        if (cleanIp === currentIp) {
            return res.status(400).json({ message: 'Cannot jail the active administrator connection IP' });
        }

        try {
            const entry = await manualJailIP(cleanIp, clampedDuration, String(reason || 'admin_manual_ban').slice(0, 100), normalizedStatus);
            res.json({
                success: true,
                message: `IP ${cleanIp} successfully placed in ${normalizedStatus.toUpperCase()} for ${clampedDuration} seconds.`,
                entry,
            });
        } catch (jailErr) {
            return res.status(400).json({ error: jailErr.message });
        }
    } catch (error) {
        next(error);
    }
};
