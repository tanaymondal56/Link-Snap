import RedeemCode from '../models/RedeemCode.js';
import User from '../models/User.js';
import SubscriptionAuditLog from '../models/SubscriptionAuditLog.js';
import { redisDel } from '../config/redis.js';
import logger from '../utils/logger.js';
import mongoose from 'mongoose';
import { calculateSubscriptionEndDate } from '../utils/dateUtils.js';
import { getEffectiveTier } from '../services/subscriptionService.js';
import { invalidateUserAnalyticsCache } from './analyticsController.js';
import { invalidateSubscriptionCache } from '../services/cacheService.js';

// Valid duration formats: 1-29 days, 1/3/6 months, 1 year, lifetime
const isValidDuration = (d) => typeof d === 'string' && /^(lifetime|1_year|6_months|3_months|1_month|([1-9]|[12][0-9])_days?)$/.test(d);

/**
 * Generate a new redeem code (Admin only)
 * POST /api/admin/redeem-codes
 */
export const generateRedeemCode = async (req, res) => {
  try {
    const { tier, duration, maxUses = 1, expiresAt, notes, customCode } = req.body;

    // Validate inputs
    if (!tier || !['pro', 'business'].includes(tier)) {
      return res.status(400).json({ message: 'Invalid tier. Must be "pro" or "business".' });
    }

    if (!duration || !isValidDuration(duration)) {
      return res.status(400).json({ message: 'Invalid duration. Must be 1-29 days, 1/3/6 months, 1 year, or lifetime.' });
    }

    // Generate or use custom code
    let code = typeof customCode === 'string' ? customCode.toUpperCase().trim() : '';
    if (!code) {
      code = RedeemCode.generateCode(tier, duration);
    }

    // Check if code already exists
    const existingCode = await RedeemCode.findOne({ code });
    if (existingCode) {
      return res.status(400).json({ message: 'This code already exists.' });
    }

    const redeemCode = await RedeemCode.create({
      code,
      tier,
      duration,
      maxUses: Math.max(1, parseInt(maxUses) || 1),
      expiresAt: expiresAt ? new Date(expiresAt) : null,
      notes,
      createdBy: req.user._id
    });

    logger.info(`[Redeem Code] Admin ${req.user.snapId} created code ${code} for ${tier}/${duration}`);

    const now = new Date();
    const formattedCode = {
      ...(redeemCode.toObject ? redeemCode.toObject() : redeemCode),
      isValid: Boolean(
        redeemCode.isActive &&
        redeemCode.usedCount < redeemCode.maxUses &&
        (!redeemCode.expiresAt || new Date(redeemCode.expiresAt) > now)
      )
    };

    res.status(201).json({
      message: 'Redeem code created successfully',
      code: formattedCode
    });

  } catch (error) {
    logger.error(`[Redeem Code Error] ${error.message}`);
    res.status(500).json({ message: 'Failed to generate redeem code' });
  }
};

/**
 * List all redeem codes (Admin only)
 * GET /api/admin/redeem-codes
 */
export const listRedeemCodes = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const { active } = req.query;

    const query = {};
    if (active === 'true') query.isActive = true;
    if (active === 'false') query.isActive = false;

    const [codes, total] = await Promise.all([
      RedeemCode.find(query)
        .populate('createdBy', 'email snapId')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      RedeemCode.countDocuments(query)
    ]);

    const now = new Date();
    const formattedCodes = codes.map(c => ({
      ...c,
      isValid: Boolean(
        c.isActive &&
        c.usedCount < c.maxUses &&
        (!c.expiresAt || new Date(c.expiresAt) > now)
      )
    }));

    res.json({
      codes: formattedCodes,
      page: parseInt(page),
      pages: Math.ceil(total / limit),
      total
    });

  } catch (error) {
    logger.error(`[Redeem Code Error] ${error.message}`);
    res.status(500).json({ message: 'Failed to list redeem codes' });
  }
};

/**
 * Update a redeem code (Admin only)
 * PUT /api/admin/redeem-codes/:id
 */
export const updateRedeemCode = async (req, res) => {
  try {
    const { id } = req.params;
    const { tier, duration, maxUses, expiresAt, notes, code: newCode, isActive } = req.body;

    // Validate ObjectId format
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid code ID format' });
    }

    const updates = {};
    if (tier) {
      if (!['pro', 'business'].includes(tier)) {
        return res.status(400).json({ message: 'Invalid tier. Must be "pro" or "business".' });
      }
      updates.tier = tier;
    }
    if (duration) {
      if (!isValidDuration(duration)) {
        return res.status(400).json({ message: 'Invalid duration. Must be 1-29 days, 1/3/6 months, 1 year, or lifetime.' });
      }
      updates.duration = duration;
    }
    if (maxUses) updates.maxUses = Math.max(1, parseInt(maxUses) || 1);
    if (expiresAt !== undefined) updates.expiresAt = expiresAt ? new Date(expiresAt) : null;
    if (notes !== undefined) updates.notes = notes;
    if (isActive !== undefined) updates.isActive = isActive;

    const existingCode = await RedeemCode.findById(id);
    if (!existingCode) {
      return res.status(404).json({ message: 'Code not found' });
    }

    // Handle code string update check
    if (typeof newCode === 'string' && newCode.trim() && newCode.toUpperCase().trim() !== existingCode.code) {
      const normalizedNewCode = newCode.toUpperCase().trim();
      const duplicate = await RedeemCode.findOne({ code: normalizedNewCode });
      if (duplicate) return res.status(400).json({ message: 'Code already exists' });
      updates.code = normalizedNewCode;
    }

    const updatedCode = await RedeemCode.findByIdAndUpdate(
      id,
      { $set: updates },
      { returnDocument: 'after', runValidators: true }
    );

    logger.info(`[Redeem Code] Admin ${req.user.snapId} updated code ${updatedCode.code}`);

    const now = new Date();
    const formattedCode = {
      ...(updatedCode.toObject ? updatedCode.toObject() : updatedCode),
      isValid: Boolean(
        updatedCode.isActive &&
        updatedCode.usedCount < updatedCode.maxUses &&
        (!updatedCode.expiresAt || new Date(updatedCode.expiresAt) > now)
      )
    };

    res.json({ message: 'Code updated successfully', code: formattedCode });

  } catch (error) {
    logger.error(`[Redeem Code Error] ${error.message}`);
    res.status(500).json({ message: 'Failed to update code' });
  }
};

/**
 * Deactivate a redeem code (Admin only)
 * DELETE /api/admin/redeem-codes/:id
 */
export const deactivateRedeemCode = async (req, res) => {
  try {
    const { id } = req.params;

    // Validate ObjectId format
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid code ID format' });
    }

    const code = await RedeemCode.findByIdAndUpdate(
      id,
      { isActive: false },
      { returnDocument: 'after' }
    );

    if (!code) {
      return res.status(404).json({ message: 'Code not found' });
    }

    logger.info(`[Redeem Code] Admin ${req.user.snapId} deactivated code ${code.code}`);

    const formattedCode = {
      ...(code.toObject ? code.toObject() : code),
      isValid: false
    };

    res.json({ message: 'Code deactivated', code: formattedCode });

  } catch (error) {
    logger.error(`[Redeem Code Error] ${error.message}`);
    res.status(500).json({ message: 'Failed to deactivate code' });
  }
};

/**
 * Redeem a code (User)
 * POST /api/subscription/redeem
 */
export const redeemCode = async (req, res) => {
  try {
    const { code } = req.body;
    const user = req.user;

    if (!code || typeof code !== 'string') {
      return res.status(400).json({ message: 'Code is required' });
    }

    const redeemCodeDoc = await RedeemCode.findOne({
      code: code.toUpperCase().trim()
    });

    if (!redeemCodeDoc) {
      return res.status(404).json({ message: 'Invalid code' });
    }

    // Check if valid
    if (!redeemCodeDoc.isActive) {
      return res.status(400).json({ message: 'This code has been deactivated' });
    }

    if (redeemCodeDoc.usedCount >= redeemCodeDoc.maxUses) {
      return res.status(400).json({ message: 'This code has reached its usage limit' });
    }

    if (redeemCodeDoc.expiresAt && new Date(redeemCodeDoc.expiresAt) < new Date()) {
      return res.status(400).json({ message: 'This code has expired' });
    }

    // Check if user already used this code
    const alreadyUsed = redeemCodeDoc.usedBy.some(
      u => u.user.toString() === user._id.toString()
    );
    if (alreadyUsed) {
      return res.status(400).json({ message: 'You have already used this code' });
    }

    // Downgrade protection - prevent redeeming LOWER tier codes (same-tier is allowed for extension)
    const tierRank = { 'free': 0, 'pro': 1, 'business': 2 };
    const currentTier = getEffectiveTier(user);
    if (tierRank[redeemCodeDoc.tier] < (tierRank[currentTier] ?? 0)) {
      return res.status(400).json({
        message: `Cannot redeem a ${redeemCodeDoc.tier} code while on ${currentTier} plan. Contact support for assistance.`
      });
    }

    // Determine timing variables
    const now = new Date();

    // Determine action type BEFORE any updates
    const isUpgrade = (tierRank[redeemCodeDoc.tier] ?? 0) > (tierRank[currentTier] ?? 0);
    const actionType = isUpgrade ? 'upgrade' : 'extend';

    // ═══════════════════════════════════════════════════════════════════════════════
    // RACE CONDITION FIX: Claim code ATOMICALLY FIRST, then upgrade user
    // This ensures only one user can claim the last use of a code
    // Cosmos DB compatible: uses findOneAndUpdate with atomic $inc
    // ═══════════════════════════════════════════════════════════════════════════════

    // Step 1: ATOMICALLY claim the code (check active, expiry, maxUses, and duplicate user in one operation)
    const claimResult = await RedeemCode.findOneAndUpdate(
      {
        _id: redeemCodeDoc._id,
        isActive: true,
        $expr: { $lt: ['$usedCount', '$maxUses'] },
        $or: [
          { expiresAt: null },
          { expiresAt: { $exists: false } },
          { expiresAt: { $gt: now } },
        ],
        'usedBy.user': { $nin: [user._id] },
      },
      {
        $inc: { usedCount: 1 },
        $push: {
          usedBy: {
            user: user._id,
            usedAt: now,
            snapId: user.snapId
          }
        }
      },
      { returnDocument: 'after' }
    );

    // If claim failed, code was expired, fully used, or already redeemed by this user
    if (!claimResult) {
      const recheckCode = await RedeemCode.findById(redeemCodeDoc._id);
      if (recheckCode?.usedBy.some(u => u.user.toString() === user._id.toString())) {
        return res.status(400).json({ message: 'You have already used this code' });
      }
      if (recheckCode?.expiresAt && new Date(recheckCode.expiresAt) <= now) {
        return res.status(400).json({ message: 'This code has expired' });
      }
      return res.status(400).json({ message: 'This code has reached its usage limit' });
    }

    // Step 2: Code successfully claimed - re-read fresh user subscription and update with compensating rollback on failure
    let endDate;
    try {
      const freshUser = await User.findById(user._id).select('subscription').lean();
      const freshTier = freshUser ? getEffectiveTier(freshUser) : currentTier;
      let startDate = now;
      if (
        freshUser?.subscription?.currentPeriodEnd &&
        freshUser.subscription.status === 'active' &&
        freshTier === redeemCodeDoc.tier
      ) {
        const existingEnd = new Date(freshUser.subscription.currentPeriodEnd);
        if (existingEnd > now) {
          startDate = existingEnd;
        }
      }
      endDate = calculateSubscriptionEndDate(startDate, redeemCodeDoc.duration);

      const updatedUserDoc = await User.findByIdAndUpdate(
        user._id,
        {
          $set: {
            'subscription.tier': redeemCodeDoc.tier,
            'subscription.status': 'active',
            'subscription.billingCycle': redeemCodeDoc.duration === 'lifetime' ? 'lifetime' : 'one_time',
            'subscription.currentPeriodStart': now,
            'subscription.currentPeriodEnd': endDate,
            'subscription.variantId': `REDEEM-${redeemCodeDoc.code}`,
            // Clear external subscription data to prevent confusion
            'subscription.subscriptionId': null,
            'subscription.customerPortalUrl': null,
            'subscription.updatePaymentUrl': null,
          }
        },
        { returnDocument: 'after' }
      );
      if (!updatedUserDoc) {
        throw new Error('User document not found during redemption update');
      }
    } catch (upgradeErr) {
      // Compensating rollback so failed user updates never permanently burn a redeem code
      await RedeemCode.updateOne(
        { _id: redeemCodeDoc._id, usedCount: { $gt: 0 } },
        {
          $inc: { usedCount: -1 },
          $pull: { usedBy: { user: user._id } },
        }
      ).catch(rbErr => logger.error(`[Redeem Code] Rollback failed for ${redeemCodeDoc.code}: ${rbErr.message}`));
      throw upgradeErr;
    }

    // Invalidate Redis user, usage, analytics, and subscription caches immediately
    await Promise.all([
      redisDel(`ls:user:${user._id}`, `ls:usage:${user._id}`).catch(() => {}),
      invalidateSubscriptionCache(user._id).catch(() => {}),
      invalidateUserAnalyticsCache(user._id).catch(() => {}),
    ]);

    // Write to subscription audit log
    try {
      await SubscriptionAuditLog.create({
        userId: user._id,
        userEmail: user.email,
        userSnapId: user.snapId || user.email,
        action: isUpgrade ? 'updated' : 'updated',
        source: 'user',
        reason: `Redeemed promo code: ${redeemCodeDoc.code} (${redeemCodeDoc.tier}/${redeemCodeDoc.duration})`,
        previousData: {
          tier: currentTier,
          status: user.subscription?.status || 'inactive',
          variantId: user.subscription?.variantId,
          billingCycle: user.subscription?.billingCycle,
          currentPeriodEnd: user.subscription?.currentPeriodEnd
        },
        newData: {
          tier: redeemCodeDoc.tier,
          status: 'active',
          variantId: `REDEEM-${redeemCodeDoc.code}`,
          billingCycle: redeemCodeDoc.duration === 'lifetime' ? 'lifetime' : 'one_time',
          currentPeriodStart: now,
          currentPeriodEnd: endDate
        }
      });
    } catch (auditErr) {
      logger.warn(`[Redeem Code] Failed to write audit log: ${auditErr.message}`);
    }

    logger.info(`[Redeem Code] User ${user.snapId} redeemed code ${redeemCodeDoc.code} for ${redeemCodeDoc.tier}`);

    res.json({
      message: isUpgrade
        ? `Successfully upgraded to ${redeemCodeDoc.tier.toUpperCase()} plan!`
        : `Subscription extended successfully!`,
      tier: redeemCodeDoc.tier,
      duration: redeemCodeDoc.duration,
      expiresAt: endDate,
      action: actionType
    });

  } catch (error) {
    logger.error(`[Redeem Code Error] ${error.message}`);
    res.status(500).json({ message: 'Failed to redeem code' });
  }
};

/**
 * Validate code and get preview details (User)
 * POST /api/subscription/redeem/validate
 */
export const validateRedeemCode = async (req, res) => {
  try {
    const { code } = req.body;
    const user = req.user;

    if (!code || typeof code !== 'string') return res.status(400).json({ message: 'Code is required' });

    const redeemCodeDoc = await RedeemCode.findOne({
      code: code.toUpperCase().trim()
    });

    if (!redeemCodeDoc) return res.status(404).json({ message: 'Invalid code' });
    if (!redeemCodeDoc.isActive) return res.status(400).json({ message: 'Code deactivated' });
    if (redeemCodeDoc.usedCount >= redeemCodeDoc.maxUses) return res.status(400).json({ message: 'Code fully used' });
    if (redeemCodeDoc.expiresAt && new Date(redeemCodeDoc.expiresAt) < new Date()) return res.status(400).json({ message: 'Code expired' });

    // Check usage
    if (redeemCodeDoc.usedBy.some(u => u.user.toString() === user._id.toString())) {
      return res.status(400).json({ message: 'You have already used this code' });
    }

    // Helper for calendar-based addition (Shared utility)
    const calculateEndDate = calculateSubscriptionEndDate;

    const now = new Date();
    let startDate = now;
    const currentTier = getEffectiveTier(user);
    if (
      user.subscription?.currentPeriodEnd && 
      user.subscription.status === 'active' && 
      currentTier === redeemCodeDoc.tier
    ) {
      const existingEnd = new Date(user.subscription.currentPeriodEnd);
      if (existingEnd > now) startDate = existingEnd;
    }

    const newExpiry = calculateEndDate(startDate, redeemCodeDoc.duration);

    const currentExpiry = user.subscription?.currentPeriodEnd || null;

    res.json({
      valid: true,
      code: redeemCodeDoc.code,
      tier: redeemCodeDoc.tier,
      duration: redeemCodeDoc.duration,
      current: {
        tier: currentTier,
        expiresAt: currentExpiry
      },
      future: {
        tier: redeemCodeDoc.tier,
        expiresAt: newExpiry,
        startsAt: startDate
      },
      warning: currentTier !== 'free' && currentTier !== redeemCodeDoc.tier ?
        `Switching from ${currentTier} to ${redeemCodeDoc.tier} will adjust your plan immediately.` : null
    });

  } catch (error) {
    logger.error(`[Validate Code Error] ${error.message}`);
    res.status(500).json({ message: 'Validation failed' });
  }
};

/**
 * Get redeem code stats (Admin)
 * GET /api/admin/redeem-codes/stats
 */
export const getRedeemCodeStats = async (req, res) => {
  try {
    // Optimized Stats (DB-level counting)
    const [totalCodes, activeCodesResult, totalRedemptionsResult, tierMetadata] = await Promise.all([
      RedeemCode.countDocuments(),
      RedeemCode.countDocuments({
        isActive: true,
        $expr: { $lt: ["$usedCount", "$maxUses"] }
      }),
      RedeemCode.aggregate([
        { $group: { _id: null, total: { $sum: "$usedCount" } } }
      ]),
      RedeemCode.aggregate([
        {
          $group: {
            _id: "$tier",
            count: { $sum: 1 },
            used: { $sum: "$usedCount" }
          }
        }
      ])
    ]);

    const activeCodes = activeCodesResult;
    const totalRedemptions = totalRedemptionsResult[0]?.total || 0;
    const byTier = tierMetadata.map(t => ({
      _id: t._id,
      count: t.count,
      used: t.used
    }));

    res.json({
      totalCodes,
      activeCodes,
      totalRedemptions,
      byTier
    });

  } catch (error) {
    logger.error(`[Redeem Code Error] ${error.message}`);
    res.status(500).json({ message: 'Failed to get stats' });
  }
};
