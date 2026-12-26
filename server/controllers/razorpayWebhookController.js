import crypto from 'node:crypto';
import mongoose from 'mongoose';
import User from '../models/User.js';
import SubscriptionAuditLog from '../models/SubscriptionAuditLog.js';
import logger from '../utils/logger.js';
import { invalidateUserAnalyticsCache } from './analyticsController.js';
import { invalidateSubscriptionCache } from '../services/cacheService.js';
import NotificationService from '../services/notificationService.js';
import { RAZORPAY_PRICING } from '../services/razorpayService.js';
import { redisDel } from '../config/redis.js';

const invalidateRazorpayUserCaches = async (userId) => {
  await Promise.all([
    invalidateUserAnalyticsCache(userId).catch(() => {}),
    invalidateSubscriptionCache(userId).catch(() => {}),
    redisDel(`ls:user:${userId}`, `ls:usage:${userId}`).catch(() => {}),
  ]);
};

const resolveRazorpayUser = async ({ userId, subscriptionId, orderId }) => {
  if (userId && mongoose.Types.ObjectId.isValid(String(userId))) {
    const byId = await User.findById(userId).select('subscription email snapId');
    if (byId) return byId;
  }
  if (subscriptionId) {
    const bySub = await User.findOne({ 'subscription.subscriptionId': subscriptionId }).select('subscription email snapId');
    if (bySub) return bySub;
  }
  if (orderId) {
    return User.findOne({ 'subscription.razorpay.orderId': orderId }).select('subscription email snapId');
  }
  return null;
};

export const handleRazorpayWebhook = async (req, res) => {
  try {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!webhookSecret) {
      logger.error('RAZORPAY_WEBHOOK_SECRET is not set');
      return res.status(500).send('Webhook secret not configured');
    }

    const signature = req.headers['x-razorpay-signature'];
    if (!signature || typeof signature !== 'string') {
      return res.status(400).send('Missing or invalid signature');
    }

    // CRITICAL: Guard against missing rawBody (would silently hash 'undefined')
    if (!req.rawBody) {
      logger.error('[Razorpay Webhook] rawBody is missing — check body parser middleware order');
      return res.status(500).send('Raw body unavailable');
    }

    // Verify signature using timing-safe hex buffer comparison (same as verifyRazorpaySignature)
    const expectedBuf = Buffer.from(
      crypto.createHmac('sha256', webhookSecret).update(req.rawBody).digest('hex'),
      'hex'
    );
    const sigBuf = Buffer.from(signature, 'hex');

    if (expectedBuf.length !== sigBuf.length || !crypto.timingSafeEqual(expectedBuf, sigBuf)) {
      logger.warn('[Razorpay Webhook] Invalid signature');
      return res.status(400).send('Invalid signature');
    }

    const event = req.body;
    const eventName = event.event;
    const paymentEntity = event.payload?.payment?.entity;
    const orderEntity = event.payload?.order?.entity;
    const subEntity = event.payload?.subscription?.entity;
    const webhookTimestamp = event.created_at ? new Date(event.created_at * 1000) : new Date();

    // ── Handle Recurring Subscription Renewal / Activation ──────────
    if (eventName === 'subscription.charged' || eventName === 'subscription.activated' || eventName === 'subscription.authenticated') {
      if (!subEntity) {
        return res.status(400).send('Missing subscription entity');
      }
      const subscriptionId = subEntity.id;
      const paymentId = paymentEntity?.id || null;
      const notes = subEntity.notes || paymentEntity?.notes || {};
      const { tier = 'pro', interval = 'monthly', userId } = notes;

      if (!RAZORPAY_PRICING[tier]?.[interval]) {
        logger.error(`[Razorpay Webhook] Invalid tier/interval in subscription notes: ${tier}/${interval}`);
        return res.status(400).send('Invalid tier or interval in subscription notes');
      }

      const previousUser = await resolveRazorpayUser({ userId, subscriptionId });
      if (!previousUser) {
        logger.error(`[Razorpay Webhook] User not found for ${eventName} (${subscriptionId})`);
        return res.status(200).send('User not found - ignored');
      }

      const previousSubscription = { ...previousUser.subscription?.toObject?.() };
      const periodStart = subEntity.current_start ? new Date(subEntity.current_start * 1000) : new Date();
      const periodEnd = subEntity.current_end
        ? new Date(subEntity.current_end * 1000)
        : (() => {
            const d = new Date(periodStart);
            if (interval === 'yearly') d.setFullYear(d.getFullYear() + 1);
            else d.setMonth(d.getMonth() + 1);
            return d;
          })();

      const filter = {
        _id: previousUser._id,
        $or: [
          { 'subscription.lastWebhookTimestamp': { $lt: webhookTimestamp } },
          { 'subscription.lastWebhookTimestamp': null },
          { 'subscription.lastWebhookTimestamp': { $exists: false } },
        ],
      };
      if (paymentId) {
        filter['subscription.razorpay.paymentId'] = { $ne: paymentId };
      }

      const setPayload = {
        'subscription.tier': tier,
        'subscription.status': 'active',
        'subscription.billingCycle': interval,
        'subscription.gateway': 'razorpay',
        'subscription.subscriptionId': subscriptionId,
        'subscription.currentPeriodStart': periodStart,
        'subscription.currentPeriodEnd': periodEnd,
        'subscription.cancelledAt': null,
        'subscription.lastWebhookTimestamp': webhookTimestamp,
      };
      if (paymentId) {
        setPayload['subscription.razorpay.paymentId'] = paymentId;
      }

      const updatedUser = await User.findOneAndUpdate(filter, { $set: setPayload }, { returnDocument: 'after' });
      if (!updatedUser) {
        logger.info(`[Razorpay Webhook] ${eventName} for ${subscriptionId} already processed or superseded`);
        return res.status(200).send('Already processed');
      }

      await invalidateRazorpayUserCaches(updatedUser._id);

      await SubscriptionAuditLog.create({
        userId: updatedUser._id,
        userEmail: updatedUser.email,
        userSnapId: updatedUser.snapId,
        action: 'razorpay_payment',
        source: 'webhook',
        reason: `Razorpay webhook processed: ${eventName} (${subscriptionId})`,
        previousData: previousSubscription,
        newData: {
          tier,
          status: 'active',
          billingCycle: interval,
          currentPeriodStart: updatedUser.subscription.currentPeriodStart,
          currentPeriodEnd: updatedUser.subscription.currentPeriodEnd,
          gateway: 'razorpay',
          subscriptionId: updatedUser.subscription.subscriptionId || null,
          razorpay: updatedUser.subscription.razorpay || null,
        },
        webhookEvent: { eventName, eventId: paymentId || subscriptionId },
      }).catch(err => logger.error(`[Razorpay Audit Log Error] ${err.message}`));

      logger.info(`[Razorpay Webhook] ${eventName} applied for ${updatedUser.snapId} (${tier}/${interval})`);
      return res.status(200).send('Success');
    }

    // ── Handle Subscription Cancelled / Halted / Pending ────────────
    if (eventName === 'subscription.cancelled' || eventName === 'subscription.halted' || eventName === 'subscription.pending') {
      if (!subEntity) {
        return res.status(400).send('Missing subscription entity');
      }
      const subscriptionId = subEntity.id;
      const notes = subEntity.notes || {};
      const previousUser = await resolveRazorpayUser({ userId: notes.userId, subscriptionId });
      if (!previousUser) {
        logger.warn(`[Razorpay Webhook] User not found for ${eventName} (${subscriptionId})`);
        return res.status(200).send('User not found - ignored');
      }

      const previousSubscription = { ...previousUser.subscription?.toObject?.() };
      const statusMap = {
        'subscription.cancelled': 'cancelled',
        'subscription.halted': 'unpaid',
        'subscription.pending': 'past_due',
      };
      const newStatus = statusMap[eventName];
      const setPayload = {
        'subscription.status': newStatus,
        'subscription.lastWebhookTimestamp': webhookTimestamp,
      };
      if (eventName === 'subscription.cancelled') {
        setPayload['subscription.cancelledAt'] = new Date();
        if (subEntity.current_end) {
          setPayload['subscription.currentPeriodEnd'] = new Date(subEntity.current_end * 1000);
        }
      }

      const updatedUser = await User.findOneAndUpdate(
        {
          _id: previousUser._id,
          $or: [
            { 'subscription.lastWebhookTimestamp': { $lt: webhookTimestamp } },
            { 'subscription.lastWebhookTimestamp': null },
            { 'subscription.lastWebhookTimestamp': { $exists: false } },
          ],
        },
        { $set: setPayload },
        { returnDocument: 'after' }
      );

      if (!updatedUser) {
        return res.status(200).send('Already processed');
      }

      await invalidateRazorpayUserCaches(updatedUser._id);

      if (eventName === 'subscription.cancelled') {
        NotificationService.subscriptionCancelled(
          updatedUser._id,
          updatedUser.email,
          updatedUser.subscription?.tier || 'pro',
          'Razorpay subscription cancelled'
        ).catch(err => logger.error(`[Razorpay Notification Error] ${err.message}`));
      } else {
        NotificationService.paymentFailed(
          updatedUser._id,
          updatedUser.email,
          'Razorpay Subscription',
          `Subscription ${newStatus} (${eventName})`
        ).catch(err => logger.error(`[Razorpay Notification Error] ${err.message}`));
      }

      await SubscriptionAuditLog.create({
        userId: updatedUser._id,
        userEmail: updatedUser.email,
        userSnapId: updatedUser.snapId,
        action: eventName === 'subscription.cancelled' ? 'cancelled' : 'updated',
        source: 'webhook',
        reason: `Razorpay webhook processed: ${eventName} (${subscriptionId})`,
        previousData: previousSubscription,
        newData: {
          tier: updatedUser.subscription?.tier,
          status: newStatus,
          billingCycle: updatedUser.subscription?.billingCycle,
          currentPeriodStart: updatedUser.subscription?.currentPeriodStart,
          currentPeriodEnd: updatedUser.subscription?.currentPeriodEnd,
          gateway: 'razorpay',
          subscriptionId: updatedUser.subscription?.subscriptionId || null,
          cancelledAt: updatedUser.subscription?.cancelledAt || null,
        },
        webhookEvent: { eventName, eventId: subscriptionId },
      }).catch(err => logger.error(`[Razorpay Audit Log Error] ${err.message}`));

      logger.info(`[Razorpay Webhook] ${eventName} updated ${updatedUser.snapId} to ${newStatus}`);
      return res.status(200).send('Success');
    }

    // ── Handle Payment Failed ───────────────────────────────────────
    if (eventName === 'payment.failed') {
      const notes = paymentEntity?.notes || {};
      const affectedUser = await resolveRazorpayUser({
        userId: notes.userId,
        subscriptionId: paymentEntity?.subscription_id,
        orderId: paymentEntity?.order_id,
      });
      if (affectedUser) {
        const failReason = paymentEntity?.error_description || paymentEntity?.error_reason || 'Payment failed';
        logger.warn(`[Razorpay Webhook] payment.failed for ${affectedUser.snapId}: ${failReason}`);
        NotificationService.paymentFailed(affectedUser._id, affectedUser.email, 'Razorpay', failReason)
          .catch(err => logger.error(`[Razorpay Notification Error] ${err.message}`));
      } else {
        logger.warn(`[Razorpay Webhook] payment.failed for unknown user (payment=${paymentEntity?.id})`);
      }
      return res.status(200).send('Payment failure logged');
    }

    // ── Handle One-Time / Order Paid ────────────────────────────────
    if (eventName !== 'order.paid') {
      return res.status(200).send('Event not handled');
    }

    if (!orderEntity) {
      return res.status(400).send('Missing order entity');
    }

    const orderId = orderEntity.id;
    const paymentId = paymentEntity?.id;
    if (!paymentId) {
      logger.error(`[Razorpay Webhook] Missing payment entity for order ${orderId}`);
      return res.status(400).send('Missing payment entity in webhook payload');
    }
    const notes = orderEntity.notes || {};
    const { tier, interval, userId } = notes;

    if (!tier || !interval || !userId) {
      logger.error(`[Razorpay Webhook] Missing notes in order ${orderId}`);
      return res.status(400).send('Invalid order metadata');
    }

    // Validate tier + interval against authoritative pricing map (defense-in-depth)
    if (!RAZORPAY_PRICING[tier]?.[interval]) {
      logger.error(`[Razorpay Webhook] Invalid tier/interval in notes: ${tier}/${interval}`);
      return res.status(400).send('Invalid tier or interval in order notes');
    }

    logger.info(`[Razorpay Webhook] Processing ${eventName} for order ${orderId}`);

    // Atomic idempotency check (same pattern as verify)
    const previousUser = await User.findById(userId).select('subscription email snapId');
    if (!previousUser) {
      logger.error(`[Razorpay Webhook] User ${userId} not found for order ${orderId}`);
      return res.status(200).send('User not found - ignored'); // Return 200 to prevent retries
    }

    const previousSubscription = { ...previousUser.subscription?.toObject?.() };

    // Calculate correct period end using calendar math, not fixed milliseconds
    const periodStart = new Date();
    const periodEnd = new Date(periodStart);
    if (interval === 'yearly') {
      periodEnd.setFullYear(periodEnd.getFullYear() + 1);
    } else {
      periodEnd.setMonth(periodEnd.getMonth() + 1);
    }

    let updatedUser;
    try {
      updatedUser = await User.findOneAndUpdate(
        {
          _id: userId,
          'subscription.razorpay.orderId': { $ne: orderId }, // Idempotency guard
          $or: [
            { 'subscription.lastWebhookTimestamp': { $lt: webhookTimestamp } },
            { 'subscription.lastWebhookTimestamp': null },
            { 'subscription.lastWebhookTimestamp': { $exists: false } }
          ]
        },
        {
          $set: {
            'subscription.tier': tier,
            'subscription.status': 'active',
            'subscription.billingCycle': interval,
            'subscription.gateway': 'razorpay',
            'subscription.currentPeriodStart': periodStart,
            'subscription.currentPeriodEnd': periodEnd,
            'subscription.razorpay.orderId': orderId,
            'subscription.razorpay.paymentId': paymentId,
            'subscription.lastWebhookTimestamp': webhookTimestamp,
          },
        },
        { returnDocument: 'after' }
      );
    } catch (dupErr) {
      if (dupErr.code === 11000) {
        logger.info(`[Razorpay Webhook] Duplicate verify for order ${orderId} — already processed`);
        return res.status(200).send('Already processed');
      }
      throw dupErr;
    }

    if (!updatedUser) {
      logger.info(`[Razorpay Webhook] Order ${orderId} already applied by frontend verify`);
      return res.status(200).send('Already processed');
    }

    // Invalidate analytics, user, usage, and subscription caches immediately
    await invalidateRazorpayUserCaches(userId);

    // Write audit log
    await SubscriptionAuditLog.create({
      userId: updatedUser._id,
      userEmail: updatedUser.email,
      userSnapId: updatedUser.snapId,
      action: 'razorpay_payment',
      source: 'webhook',
      reason: `Razorpay webhook processed: ${orderId}`,
      previousData: previousSubscription,
      newData: {
        tier,
        status: 'active',
        billingCycle: interval,
        currentPeriodStart: updatedUser.subscription.currentPeriodStart,
        currentPeriodEnd: updatedUser.subscription.currentPeriodEnd,
        gateway: 'razorpay',
        subscriptionId: updatedUser.subscription.subscriptionId || null,
        customerId: updatedUser.subscription.customerId || null,
        variantId: updatedUser.subscription.variantId || null,
        razorpay: updatedUser.subscription.razorpay || null,
      },
    }).catch(err => logger.error(`[Razorpay Audit Log Error] ${err.message}`));

    logger.info(`[Razorpay Webhook] User ${updatedUser.snapId} upgraded to ${tier} (${interval})`);

    res.status(200).send('Success');

  } catch (error) {
    logger.error(`[Razorpay Webhook Error] ${error.message}`);
    res.status(500).send('Internal Server Error');
  }
};
