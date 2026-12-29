import express from 'express';
import { createOrder, verifyPayment } from '../controllers/razorpayController.js';
import { protect } from '../middleware/authMiddleware.js';
import rateLimit from 'express-rate-limit';
import { createRedisStore } from '../middleware/rateLimiter.js';
import { getUserIP } from '../middleware/strictProxyGate.js';

const router = express.Router();

// Rate limit: 5 order attempts per minute per user (Redis-backed across HPA pods)
const orderLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  store: createRedisStore('razorpay_order'),
  message: { message: 'Too many payment attempts. Please try again in a minute.' },
  keyGenerator: (req) => req.user?._id?.toString() || getUserIP(req),
  validate: { keyGeneratorIpFallback: false },
});

// Rate limit: 10 verify attempts per minute per user (Redis-backed across HPA pods)
const verifyLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  store: createRedisStore('razorpay_verify'),
  message: { message: 'Too many verification attempts.' },
  keyGenerator: (req) => req.user?._id?.toString() || getUserIP(req),
  validate: { keyGeneratorIpFallback: false },
});

router.post('/order',  protect, orderLimiter,  createOrder);
router.post('/verify', protect, verifyLimiter, verifyPayment);

export default router;
