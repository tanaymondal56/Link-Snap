import express from 'express';
import mongoose from 'mongoose';
import { verifyToken } from '../middleware/authMiddleware.js';
import { optionalAuth } from '../middleware/optionalAuth.js';
import Feedback from '../models/Feedback.js';
import { escapeRegex } from '../utils/regexUtils.js';
import rateLimit from 'express-rate-limit';
import { createRedisStore } from '../middleware/rateLimiter.js';
import { getUserIP } from '../middleware/strictProxyGate.js';
import { isWhitelisted } from '../services/restrictedZoneService.js';

const router = express.Router();

// ============================================
// RATE LIMITERS
// ============================================

// Rate limiter for feedback submissions (5 per hour per IP, Redis-backed across HPA pods)
const feedbackLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  store: createRedisStore('feedback_submit'),
  message: { message: 'Too many feedback submissions. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => getUserIP(req),
  skip: (req) => isWhitelisted(getUserIP(req)),
  validate: { keyGeneratorIpFallback: false }
});

// Rate limiter for voting (30 per minute per user to prevent spam clicking, Redis-backed)
const voteLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 30,
  store: createRedisStore('feedback_vote'),
  message: { message: 'Too many vote attempts. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?._id?.toString() || getUserIP(req),
  validate: { keyGeneratorIpFallback: false }
});

// ============================================
// SECURITY HELPERS
// ============================================

/**
 * Sanitize user input to prevent XSS attacks
 * Escapes HTML characters to prevent any injection
 */
const sanitizeInput = (input) => {
  if (!input || typeof input !== 'string') return '';
  
  // Limit input length first to prevent any DoS
  let result = input.slice(0, 10000);
  
  // Escape HTML special characters (most secure approach)
  // This converts dangerous characters to safe HTML entities
  result = result
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
  
  // Remove dangerous URL schemes (case insensitive, loop until clean)
  // Covers javascript:, data:, and vbscript: protocols
  let prev;
  do {
    prev = result;
    result = result.split('javascript:').join('');
    result = result.split('JAVASCRIPT:').join('');
    result = result.split('data:').join('');
    result = result.split('DATA:').join('');
    result = result.split('vbscript:').join('');
    result = result.split('VBSCRIPT:').join('');
  } while (result !== prev);
  
  // Remove event handlers like onclick=, onload=, etc.
  // Loop until no more matches to handle nested patterns
  do {
    prev = result;
    result = result.replace(/on[a-z]{1,15}=/gi, '');
  } while (result !== prev);
  
  // Remove potential SQL injection patterns
  result = result.replace(/[";]/g, '');
  
  // Trim whitespace
  return result.trim();
};

/**
 * Validate MongoDB ObjectId format
 */
const isValidObjectId = (id) => {
  return mongoose.Types.ObjectId.isValid(id);
};

/**
 * Validate email format
 */
const isValidEmail = (email) => {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
};

// ============================================
// ROUTES
// ============================================

/**
 * @route   POST /feedback
 * @desc    Submit new feedback (auth optional)
 * @access  Public (with rate limiting)
 */
router.post('/', feedbackLimiter, optionalAuth, async (req, res) => {
  try {
    const { type, category, title, message, email, notifyOnUpdate, website } = req.body;
    
    // Honeypot check - if 'website' field is filled, it's likely a bot
    // This field is hidden in the UI and should never be filled by real users
    if (website) {
      // Silently accept but don't save (trick bots into thinking it worked)
      return res.status(201).json({
        message: 'Thank you for your feedback!',
        feedback: { _id: 'temp', title: title, type: type || 'feature_request', status: 'new' }
      });
    }
    
    // Sanitize inputs
    const sanitizedTitle = sanitizeInput(title);
    const sanitizedMessage = sanitizeInput(message);
    const sanitizedEmail = email ? sanitizeInput(email).toLowerCase() : '';
    
    // Validation
    if (!sanitizedTitle || sanitizedTitle.length < 5) {
      return res.status(400).json({ message: 'Title must be at least 5 characters' });
    }
    if (sanitizedTitle.length > 100) {
      return res.status(400).json({ message: 'Title cannot exceed 100 characters' });
    }
    if (!sanitizedMessage || sanitizedMessage.length < 20) {
      return res.status(400).json({ message: 'Please provide more details (min 20 characters)' });
    }
    if (sanitizedMessage.length > 2000) {
      return res.status(400).json({ message: 'Message cannot exceed 2000 characters' });
    }
    
    // If not logged in, email is required
    if (!req.user && !sanitizedEmail) {
      return res.status(400).json({ message: 'Email is required for anonymous submissions' });
    }
    if (!req.user && !isValidEmail(sanitizedEmail)) {
      return res.status(400).json({ message: 'Please provide a valid email address' });
    }
    
    // Validate type
    const validTypes = ['feature_request', 'bug_report', 'improvement', 'question'];
    const feedbackType = validTypes.includes(type) ? type : 'feature_request';
    
    // Validate category
    const validCategories = ['general', 'links', 'analytics', 'ui', 'api', 'mobile', 'other'];
    const feedbackCategory = validCategories.includes(category) ? category : 'general';
    
    // Create feedback
    const feedback = new Feedback({
      user: req.user?._id || null,
      email: sanitizedEmail || req.user?.email,
      type: feedbackType,
      category: feedbackCategory,
      title: sanitizedTitle,
      message: sanitizedMessage,
      notifyOnUpdate: notifyOnUpdate || false,
      // Screenshot disabled for now - field exists but not accepting uploads
    });
    
    await feedback.save();
    
    res.status(201).json({
      message: 'Thank you for your feedback!',
      feedback: {
        _id: feedback._id,
        title: feedback.title,
        type: feedback.type,
        status: feedback.status
      }
    });
  } catch (error) {
    console.error('Feedback submission error:', error);
    res.status(500).json({ message: 'Failed to submit feedback' });
  }
});

/**
 * @route   GET /feedback/public
 * @desc    Get public feature requests / feedback (Ideas Board)
 * @access  Public (optionalAuth for hasVoted flag)
 */
router.get('/public', optionalAuth, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const allowedPublicStatuses = ['under_review', 'planned', 'in_progress', 'completed'];
    const query = { 
      isDeleted: false,
      status: { $in: allowedPublicStatuses }
    };

    // Filtering
    if (req.query.status && req.query.status !== 'all') {
      // Ensure requested status is within allowed public statuses to prevent bypassing moderation
      if (allowedPublicStatuses.includes(req.query.status)) {
        query.status = req.query.status;
      }
    }
    
    if (req.query.category && req.query.category !== 'all') {
      query.category = req.query.category;
    }

    if (req.query.type && req.query.type !== 'all') {
      query.type = req.query.type;
    } else {
      // By default, only show feature_requests & improvements on public board
      query.type = { $in: ['feature_request', 'improvement'] };
    }

    if (req.query.search) {
      // Security: escape regex metacharacters BEFORE constructing RegExp.
      // sanitizeInput only escapes HTML — without escapeRegex an attacker can
      // submit catastrophic patterns like "(a+)+$" causing ReDoS.
      const searchTerm = String(req.query.search).slice(0, 200);
      const searchRegex = new RegExp(escapeRegex(searchTerm), 'i');
      query.$or = [
        { title: searchRegex },
        { message: searchRegex }
      ];
    }

    // Sorting
    let sort = { voteCount: -1, createdAt: -1 };
    if (req.query.sort === 'newest') {
      sort = { createdAt: -1 };
    } else if (req.query.sort === 'oldest') {
      sort = { createdAt: 1 };
    }

    const [feedbacks, total] = await Promise.all([
      Feedback.find(query)
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .select('title message type category status voteCount createdAt')
        .lean(),
      Feedback.countDocuments(query)
    ]);

    const userId = req.user?._id?.toString();
    const votedIds = new Set();
    
    if (userId && feedbacks.length > 0) {
        const itemIds = feedbacks.map(item => item._id);
        const votedDocs = await Feedback.find({
            _id: { $in: itemIds },
            'votes.user': userId
        }).select('_id').lean();
        votedDocs.forEach(doc => votedIds.add(doc._id.toString()));
    }

    const items = feedbacks.map(item => ({
      ...item,
      hasVoted: votedIds.has(item._id.toString())
    }));

    res.json({
      items,
      pagination: {
        page,
        limit,
        totalItems: total,
        totalPages: Math.ceil(total / limit),
        hasMore: (skip + items.length) < total
      }
    });
  } catch (error) {
    console.error('Fetch public feedback error:', error);
    res.status(500).json({ message: 'Failed to fetch public feedback' });
  }
});

/**
 * @route   POST /feedback/:id/vote
 * @desc    Upvote a feedback item
 * @access  Private (logged in users only)
 */
router.post('/:id/vote', verifyToken, voteLimiter, async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid feedback ID' });
    }

    // Atomic update: only add vote if user hasn't voted yet
    const feedback = await Feedback.findOneAndUpdate(
      { 
        _id: req.params.id, 
        'votes.user': { $ne: req.user._id },
        isDeleted: false 
      },
      { 
        $push: { votes: { user: req.user._id } },
        $inc: { voteCount: 1 }
      },
      { returnDocument: 'after' }
    );
    
    if (!feedback) {
      // Logic: If update failed, either NOT FOUND or ALREADY VOTED
      const existing = await Feedback.findOne({ _id: req.params.id, isDeleted: false });
      if (!existing) {
        return res.status(404).json({ message: 'Feedback not found' });
      }
      return res.status(400).json({ message: 'You have already voted for this feedback' });
    }
    
    res.json({
      message: 'Vote added',
      voteCount: feedback.voteCount,
      hasVoted: true
    });
  } catch (error) {
    console.error('Vote error:', error);
    res.status(500).json({ message: 'Failed to add vote' });
  }
});

/**
 * @route   DELETE /feedback/:id/vote
 * @desc    Remove upvote from a feedback item
 * @access  Private (logged in users only)
 */
router.delete('/:id/vote', verifyToken, voteLimiter, async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid feedback ID' });
    }
    
    // Atomic update: only remove if user HAS voted
    const feedback = await Feedback.findOneAndUpdate(
      { 
        _id: req.params.id, 
        'votes.user': req.user._id,
        isDeleted: false 
      },
      { 
        $pull: { votes: { user: req.user._id } },
        $inc: { voteCount: -1 }
      },
      { returnDocument: 'after' }
    );
    
    if (!feedback) {
      const existing = await Feedback.findOne({ _id: req.params.id, isDeleted: false });
      if (!existing) {
        return res.status(404).json({ message: 'Feedback not found' });
      }
      return res.status(400).json({ message: 'You have not voted for this feedback' });
    }
    
    res.json({
      message: 'Vote removed',
      voteCount: feedback.voteCount,
      hasVoted: false
    });
  } catch (error) {
    console.error('Remove vote error:', error);
    res.status(500).json({ message: 'Failed to remove vote' });
  }
});

export default router;

