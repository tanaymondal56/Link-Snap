import express from 'express';
import rateLimit from 'express-rate-limit';
import { createRedisStore } from '../middleware/rateLimiter.js';
import { verifyToken } from '../middleware/authMiddleware.js';
import { verifyAdmin } from '../middleware/verifyAdmin.js';
import { ipWhitelist } from '../middleware/ipWhitelist.js';
import { optionalAuth } from '../middleware/optionalAuth.js';
import { getUserIP } from '../middleware/strictProxyGate.js';
import {
    getPublicChangelogs,
    getPublicLatestVersion,
    getPublicRoadmap,
    getAllChangelogs,
    getChangelogById,
    createChangelog,
    updateChangelog,
    deleteChangelog,
    duplicateChangelog,
    togglePublish,
    getLatestVersion,
    bulkDeleteChangelogs,
    bulkPublishChangelogs,
    reorderChangelogs,
    voteRoadmapItem,
    unvoteRoadmapItem,
    bulkImportChangelogs
} from '../controllers/changelogController.js';

const router = express.Router();

// Rate limiter for public endpoints (100 requests per 15 minutes per IP, Redis-backed)
const publicRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100,
    store: createRedisStore('changelog_public'),
    message: { message: 'Too many requests, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => getUserIP(req),
    validate: false,
});

// Rate limiter for voting (30 per minute per user, Redis-backed)
const voteLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 30,
    store: createRedisStore('roadmap_vote'),
    message: { message: 'Too many vote attempts. Please slow down.' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?._id?.toString() || getUserIP(req),
    validate: false
});

// Rate limiter for JSON imports (20 per hour per admin, Redis-backed) — imports are heavy
const importRateLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 20,
    store: createRedisStore('changelog_import'),
    message: { message: 'Too many imports. Please wait before importing again.' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?._id?.toString() || getUserIP(req),
    validate: false
});

// Public routes - no auth required, rate limited
router.get('/', publicRateLimiter, getPublicChangelogs);
router.get('/version', publicRateLimiter, getPublicLatestVersion);
router.get('/roadmap', publicRateLimiter, optionalAuth, getPublicRoadmap);

// Upvoting routes (require authentication)
router.post('/roadmap/:id/vote', verifyToken, voteLimiter, voteRoadmapItem);
router.delete('/roadmap/:id/vote', verifyToken, voteLimiter, unvoteRoadmapItem);

// Admin routes - require IP whitelist + auth + admin role
router.get('/admin', ipWhitelist, verifyToken, verifyAdmin, getAllChangelogs);
router.get('/admin/latest-version', ipWhitelist, verifyToken, verifyAdmin, getLatestVersion);
router.post('/admin', ipWhitelist, verifyToken, verifyAdmin, createChangelog);

// Bulk operations (must be mounted before /admin/:id to avoid route shadowing)
router.delete('/admin/bulk', ipWhitelist, verifyToken, verifyAdmin, bulkDeleteChangelogs);
router.patch('/admin/bulk/publish', ipWhitelist, verifyToken, verifyAdmin, bulkPublishChangelogs);
router.patch('/admin/reorder', ipWhitelist, verifyToken, verifyAdmin, reorderChangelogs);

// Bulk JSON import
router.post(
    '/admin/import',
    ipWhitelist,
    verifyToken,
    verifyAdmin,
    importRateLimiter,
    bulkImportChangelogs
);

// Individual item operations (:id routes)
router.get('/admin/:id', ipWhitelist, verifyToken, verifyAdmin, getChangelogById);
router.put('/admin/:id', ipWhitelist, verifyToken, verifyAdmin, updateChangelog);
router.delete('/admin/:id', ipWhitelist, verifyToken, verifyAdmin, deleteChangelog);
router.post('/admin/:id/duplicate', ipWhitelist, verifyToken, verifyAdmin, duplicateChangelog);
router.patch('/admin/:id/publish', ipWhitelist, verifyToken, verifyAdmin, togglePublish);

export default router;
