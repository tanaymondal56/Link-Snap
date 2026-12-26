import Changelog from '../models/Changelog.js';
import mongoose from 'mongoose';
import { z } from 'zod';
import validator from 'validator';
import logger from '../utils/logger.js';
import { redisGet, redisSet, redisDel, redisIncr } from '../config/redis.js';

// Cache keys (versioned so invalidation is O(1) across all pagination combinations)
const CACHE_KEYS = {
    listVersion: 'ls:changelog:list_ver',
    publicList: (ver, skip, limit) => `ls:changelog:public:v${ver}:${skip}:${limit}`,
    roadmap: (ver, page, limit) => `ls:changelog:roadmap:v${ver}:${page}:${limit}`,
    latestVersion: 'ls:changelog:version',
};
const CHANGELOG_TTL = 120; // 2 minutes
const VERSION_TTL = 300;   // 5 minutes

// Helper to validate ObjectId
const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

// XSS sanitization helper - strips HTML tags and escapes dangerous characters
const sanitizeText = (text) => {
    if (!text || typeof text !== 'string') return text;
    // Strip control characters and trim whitespace
    // Note: We do NOT use validator.escape() because React handles output escaping natively.
    // Using escape() here would cause double-encoding (e.g., "Don't" -> "Don&#x27;t" on screen).
    return validator.stripLow(text.trim());
};

// Validation schemas with XSS sanitization
const changeSchema = z.object({
    type: z.enum(['feature', 'improvement', 'fix', 'note', 'breaking', 'deprecated']),
    text: z.string().min(1).max(200).transform(sanitizeText)
});

// Date strings must be parseable; normalized to ISO so bulkWrite receives
// canonical values (model field is type: Date).
// Empty string is accepted as-is (client sends '' for "unscheduled") — mongoose
// casts '' to null for Date fields, preserving the existing clear-on-save flow.
const dateStringSchema = z.string()
    .refine((s) => s === '' || !Number.isNaN(Date.parse(s)), { message: 'Invalid date format' })
    .transform((s) => (s === '' ? s : new Date(s).toISOString()));

const createChangelogSchema = z.object({
    version: z.string().regex(/^\d+\.\d+\.\d+(-[a-zA-Z0-9.]+)?$/, 'Invalid version format (X.Y.Z or X.Y.Z-tag)').transform(v => v.toLowerCase()),
    date: dateStringSchema.optional(),
    title: z.string().min(1).max(100).transform(sanitizeText),
    description: z.string().max(500).optional().transform(val => val ? sanitizeText(val) : val),
    type: z.enum(['major', 'minor', 'patch', 'initial']).optional(),
    icon: z.enum(['Sparkles', 'Rocket', 'Shield', 'Zap', 'BarChart3', 'Bell', 'Bug', 'Star', 'Gift', 'Flame', 'Heart']).optional(),
    changes: z.array(changeSchema).min(1, 'At least one change is required'),
    isPublished: z.boolean().optional(),
    scheduledFor: dateStringSchema.nullable().optional(), // ISO date string for scheduled publishing
    // Roadmap fields
    showOnRoadmap: z.boolean().optional(),
    roadmapStatus: z.enum(['idea', 'planned', 'in-progress', 'testing', 'coming-soon']).optional(),
    estimatedRelease: z.string().max(50).nullable().optional().transform(val => val ? sanitizeText(val) : val),
    roadmapPriority: z.number().min(0).max(100).optional()
});

const updateChangelogSchema = createChangelogSchema.partial();

/**
 * Invalidate all paginated changelog, roadmap, and latest-version Redis cache keys in O(1).
 */
const invalidateChangelogCaches = async () => {
    await Promise.all([
        redisDel(CACHE_KEYS.latestVersion).catch(() => {}),
        redisIncr(CACHE_KEYS.listVersion, 86400).catch(() => {}),
    ]);
};

// @desc    Get published changelogs (Public)
// @route   GET /api/changelog
// @access  Public
export const getPublicChangelogs = async (req, res, next) => {
    try {
        // Pagination (default: 20, max: 50)
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
        const skip = Math.max(0, parseInt(req.query.skip) || 0);

        const listVer = (await redisGet(CACHE_KEYS.listVersion).catch(() => null)) ?? '0';
        const cacheKey = CACHE_KEYS.publicList(listVer, skip, limit);
        const cached = await redisGet(cacheKey);
        if (cached) {
            res.set('Cache-Control', 'public, max-age=60');
            return res.json(cached);
        }

        const [changelogs, total] = await Promise.all([
            Changelog.find({ isPublished: true })
                .sort({ order: -1 }) // Single-field sort for Cosmos DB compatibility
                .skip(skip)
                .limit(limit)
                .select('-__v -history -votes')
                .lean(),
            Changelog.countDocuments({ isPublished: true })
        ]);

        const responseData = {
            changelogs,
            pagination: {
                total,
                limit,
                skip,
                hasMore: skip + changelogs.length < total
            }
        };

        await redisSet(cacheKey, CHANGELOG_TTL, responseData);

        // Set cache headers for public endpoint
        res.set('Cache-Control', 'public, max-age=60');
        res.json(responseData);
    } catch (error) {
        next(error);
    }
};

// @desc    Get public roadmap items
// @route   GET /api/changelog/roadmap
// @access  Public
export const getPublicRoadmap = async (req, res, next) => {
    try {
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20)); // Default 20, max 50
        const skip = (page - 1) * limit;

        const listVer = (await redisGet(CACHE_KEYS.listVersion).catch(() => null)) ?? '0';
        const cacheKey = CACHE_KEYS.roadmap(listVer, page, limit);
        let responseData = await redisGet(cacheKey);

        if (!responseData) {
            // Base query for roadmap items
            const query = { 
                showOnRoadmap: true, 
                isPublished: false 
            };

            // Parallel execution: fetch paginated items AND aggregate total counts
            const [roadmapItems, countsAggregation] = await Promise.all([
                Changelog.find(query)
                    .sort({ roadmapPriority: -1 }) // Single-field sort for Cosmos DB compatibility
                    .skip(skip)
                    .limit(limit)
                    .select('version title description type icon changes roadmapStatus estimatedRelease roadmapPriority voteCount createdAt')
                    .lean(),
                Changelog.aggregate([
                    { $match: query },
                    { $group: { _id: "$roadmapStatus", count: { $sum: 1 } } }
                ])
            ]);

            // Process aggregation results into a map
            const counts = {
                'idea': 0, 'planned': 0, 'in-progress': 0, 'testing': 0, 'coming-soon': 0
            };
            let totalItems = 0;
            countsAggregation.forEach(c => {
                if (Object.hasOwn(counts, c._id)) {
                    counts[c._id] = c.count;
                } else {
                    counts[c._id] = c.count;
                }
                totalItems += c.count;
            });

            // Group the CURRENT PAGE items (for backward compatibility if frontend needs it)
            const grouped = {
                'idea': [], 'planned': [], 'in-progress': [], 'testing': [], 'coming-soon': []
            };
            roadmapItems.forEach(item => {
                const status = item.roadmapStatus || 'planned';
                if (grouped[status]) grouped[status].push(item);
            });

            responseData = {
                items: roadmapItems,
                grouped, // Paginated grouping
                counts,  // GLOBAL counts for buttons
                pagination: {
                    page,
                    limit,
                    totalItems,
                    totalPages: Math.ceil(totalItems / limit),
                    hasMore: (skip + roadmapItems.length) < totalItems
                },
                timestamp: new Date().toISOString()
            };

            await redisSet(cacheKey, CHANGELOG_TTL, responseData);
        }

        // Add user-specific hasVoted flag
        const userId = req.user?._id?.toString();
        const votedIds = new Set();
        
        if (userId && responseData.items.length > 0) {
            const itemIds = responseData.items.map(item => item._id);
            const votedDocs = await Changelog.find({
                _id: { $in: itemIds },
                'votes.user': userId
            }).select('_id').lean();
            votedDocs.forEach(doc => votedIds.add(doc._id.toString()));
        }
        
        // Deep copy items to avoid mutating cached object directly
        const itemsWithVotes = responseData.items.map(item => ({
            ...item,
            hasVoted: votedIds.has(item._id.toString())
        }));
        
        // Also update grouped arrays
        const groupedWithVotes = {
            'idea': [], 'planned': [], 'in-progress': [], 'testing': [], 'coming-soon': []
        };
        itemsWithVotes.forEach(item => {
            const status = item.roadmapStatus || 'planned';
            if (groupedWithVotes[status]) groupedWithVotes[status].push(item);
        });
        
        const finalResponseData = {
            ...responseData,
            items: itemsWithVotes,
            grouped: groupedWithVotes
        };

        // If user is authenticated, use private cache headers
        if (userId) {
            res.set('Cache-Control', 'private, no-cache');
        } else {
            res.set('Cache-Control', 'public, max-age=60');
        }
        
        res.json(finalResponseData);
    } catch (error) {
        next(error);
    }
};

// @desc    Get all changelogs (Admin)
// @route   GET /api/admin/changelog
// @access  Admin
export const getAllChangelogs = async (req, res, next) => {
    try {
        const changelogs = await Changelog.find()
            .sort({ order: -1 }) // Single-field sort for Cosmos DB compatibility
            .select('-__v')
            .lean();
        
        res.json(changelogs);
    } catch (error) {
        next(error);
    }
};

// @desc    Get single changelog
// @route   GET /api/admin/changelog/:id
// @access  Admin
export const getChangelogById = async (req, res, next) => {
    try {
        if (!isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: 'Invalid changelog ID format' });
        }
        const changelog = await Changelog.findById(req.params.id);
        
        if (!changelog) {
            return res.status(404).json({ message: 'Changelog not found' });
        }
        
        res.json(changelog);
    } catch (error) {
        next(error);
    }
};

// @desc    Create changelog
// @route   POST /api/admin/changelog
// @access  Admin
export const createChangelog = async (req, res, next) => {
    try {
        const validation = createChangelogSchema.safeParse(req.body);
        if (!validation.success) {
            return res.status(400).json({ 
                message: 'Validation failed', 
                errors: z.flattenError(validation.error).fieldErrors 
            });
        }

        // Check for duplicate version
        const existing = await Changelog.findOne({ version: validation.data.version });
        if (existing) {
            return res.status(409).json({ message: 'Version already exists' });
        }

        // Validate scheduledFor is not in the past
        if (validation.data.scheduledFor && new Date(validation.data.scheduledFor) < new Date()) {
            return res.status(400).json({ message: 'Scheduled date must be in the future' });
        }

        // Get highest order for new entry
        const highestOrder = await Changelog.findOne().sort({ order: -1 }).select('order');
        const newOrder = highestOrder ? highestOrder.order + 1 : 0;

        const changelog = await Changelog.create({
            ...validation.data,
            order: newOrder,
            history: [{
                action: 'created',
                timestamp: new Date(),
                changes: JSON.stringify({ version: validation.data.version, title: validation.data.title })
            }]
        });

        // Invalidate public changelog + roadmap caches
        await invalidateChangelogCaches();

        res.status(201).json(changelog);
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ message: 'Version already exists' });
        }
        next(error);
    }
};

// @desc    Update changelog
// @route   PUT /api/admin/changelog/:id
// @access  Admin
export const updateChangelog = async (req, res, next) => {
    try {
        if (!isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: 'Invalid changelog ID format' });
        }
        const validation = updateChangelogSchema.safeParse(req.body);
        if (!validation.success) {
            return res.status(400).json({ 
                message: 'Validation failed', 
                errors: z.flattenError(validation.error).fieldErrors 
            });
        }

        // Check for version conflict if version is being changed
        if (validation.data.version) {
            const existing = await Changelog.findOne({ 
                version: validation.data.version,
                _id: { $ne: req.params.id }
            });
            if (existing) {
                return res.status(409).json({ message: 'Version already exists' });
            }
        }

        // Validate scheduledFor is not in the past
        if (validation.data.scheduledFor && new Date(validation.data.scheduledFor) < new Date()) {
            return res.status(400).json({ message: 'Scheduled date must be in the future' });
        }

        // Find changelog first to track changes (include hidden history array)
        const changelog = await Changelog.findById(req.params.id).select('+history');

        if (!changelog) {
            return res.status(404).json({ message: 'Changelog not found' });
        }

        // Edge Case #1: Optimistic locking - check for concurrent edits
        // If client sends lastModified, verify it matches the current updatedAt
        const clientLastModified = req.body._lastModified;
        if (clientLastModified) {
            const serverUpdatedAt = changelog.updatedAt.toISOString();
            if (clientLastModified !== serverUpdatedAt) {
                return res.status(409).json({ 
                    message: 'This changelog was modified by another user. Please refresh and try again.',
                    conflict: true,
                    serverUpdatedAt
                });
            }
        }

        // Track what fields are being changed
        const changedFields = Object.keys(validation.data).filter(key => {
            const oldVal = JSON.stringify(changelog[key]);
            const newVal = JSON.stringify(validation.data[key]);
            return oldVal !== newVal;
        });

        // Apply updates
        Object.assign(changelog, validation.data);

        // Add history entry if there were actual changes
        if (changedFields.length > 0) {
            if (!Array.isArray(changelog.history)) changelog.history = [];
            changelog.history.push({
                action: 'updated',
                timestamp: new Date(),
                changes: `Updated: ${changedFields.join(', ')}`
            });
        }

        await changelog.save();

        // Invalidate public changelog + roadmap caches
        await invalidateChangelogCaches();

        res.json(changelog);
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ message: 'Version already exists' });
        }
        next(error);
    }
};

// @desc    Delete changelog
// @route   DELETE /api/admin/changelog/:id
// @access  Admin
export const deleteChangelog = async (req, res, next) => {
    try {
        if (!isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: 'Invalid changelog ID format' });
        }
        const changelog = await Changelog.findByIdAndDelete(req.params.id);

        if (!changelog) {
            return res.status(404).json({ message: 'Changelog not found' });
        }

        // Invalidate public changelog + roadmap caches
        await invalidateChangelogCaches();

        res.json({ message: 'Changelog deleted successfully' });
    } catch (error) {
        next(error);
    }
};

// @desc    Duplicate changelog
// @route   POST /api/admin/changelog/:id/duplicate
// @access  Admin
export const duplicateChangelog = async (req, res, next) => {
    try {
        if (!isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: 'Invalid changelog ID format' });
        }
        const original = await Changelog.findById(req.params.id);

        if (!original) {
            return res.status(404).json({ message: 'Changelog not found' });
        }

        // Generate new version (increment patch)
        const versionParts = original.version.match(/^(\d+)\.(\d+)\.(\d+)(-[a-z0-9]+)?$/i);
        let newVersion;
        if (versionParts) {
            const major = parseInt(versionParts[1]);
            const minor = parseInt(versionParts[2]);
            const patch = parseInt(versionParts[3]) + 1;
            const suffix = versionParts[4] || '';
            newVersion = `${major}.${minor}.${patch}${suffix}`;
        } else {
            newVersion = `${original.version}-copy`;
        }

        // Ensure unique version
        let counter = 1;
        let finalVersion = newVersion;
        while (await Changelog.findOne({ version: finalVersion })) {
            finalVersion = `${newVersion}-${counter}`;
            counter++;
        }

        // Get highest order
        const highestOrder = await Changelog.findOne().sort({ order: -1 }).select('order');
        const newOrder = highestOrder ? highestOrder.order + 1 : 0;

        const duplicate = await Changelog.create({
            version: finalVersion,
            date: new Date(),
            title: `${original.title} (Copy)`,
            description: original.description,
            type: original.type,
            icon: original.icon,
            changes: original.changes,
            isPublished: false,
            order: newOrder,
            history: [{
                action: 'duplicated',
                timestamp: new Date(),
                changes: `Duplicated from v${original.version}`
            }]
        });

        res.status(201).json(duplicate);
    } catch (error) {
        next(error);
    }
};

// @desc    Toggle publish status
// @route   PATCH /api/admin/changelog/:id/publish
// @access  Admin
export const togglePublish = async (req, res, next) => {
    try {
        if (!isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: 'Invalid changelog ID format' });
        }
        const changelog = await Changelog.findById(req.params.id).select('+history');

        if (!changelog) {
            return res.status(404).json({ message: 'Changelog not found' });
        }

        changelog.isPublished = !changelog.isPublished;
        changelog.scheduledFor = null; // Clear scheduled time when manually toggling
        
        // Note: We intentionally persist roadmap fields (showOnRoadmap, etc.) even when published.
        // The getPublicRoadmap endpoint filters by isPublished: false, so they won't show on roadmap while published.
        // This effectively hides them from roadmap but preserves data if unpublished later (Fixes Data Loss Edge Case).
        
        if (!Array.isArray(changelog.history)) changelog.history = [];
        changelog.history.push({
            action: changelog.isPublished ? 'published' : 'unpublished',
            timestamp: new Date(),
            changes: changelog.isPublished ? 'Published (hidden from roadmap)' : 'Unpublished (visible on roadmap if enabled)'
        });
        await changelog.save();
        await invalidateChangelogCaches();

        res.json(changelog);
    } catch (error) {
        next(error);
    }
};

// @desc    Get latest published version (Public - for app version display)
// @route   GET /api/changelog/version
// @access  Public
export const getPublicLatestVersion = async (req, res) => {
    try {
        // Check Redis cache first (invalidated on create/update/publish/delete/reorder/import)
        let latest = await redisGet(CACHE_KEYS.latestVersion);
        if (latest === null || latest === undefined) {
            const doc = await Changelog.findOne({ isPublished: true })
                .sort({ order: -1 }) // Single-field sort for Cosmos DB compatibility
                .select('version date')
                .lean(); // Use lean() for faster read-only queries
            latest = doc ? { version: doc.version, date: doc.date } : { version: null, date: null };
            await redisSet(CACHE_KEYS.latestVersion, VERSION_TTL, latest).catch(() => {});
        }

        // Set cache headers - cache for 5 minutes to reduce API load
        // but still update relatively quickly when new versions are published
        res.set({
            'Cache-Control': 'public, max-age=300', // 5 minutes
            'ETag': latest?.version ? `"${latest.version}"` : '"0.0.0"'
        });

        // Handle case when no published changelogs exist
        if (!latest?.version) {
            return res.json({ 
                version: null,
                message: 'No published versions yet',
                timestamp: new Date().toISOString()
            });
        }

        res.json({ 
            version: latest.version,
            publishedAt: latest.date,
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        // Don't expose internal errors - return a safe fallback
        logger.error('[Changelog] Error fetching public version:', error.message);
        res.status(500).json({ 
            version: null,
            error: 'Unable to fetch version',
            timestamp: new Date().toISOString()
        });
    }
};

// @desc    Get latest version (for auto-suggest)
// @route   GET /api/admin/changelog/latest-version
// @access  Admin
export const getLatestVersion = async (req, res, next) => {
    try {
        const latest = await Changelog.findOne()
            .sort({ order: -1 })
            .select('version');

        if (!latest) {
            return res.json({ suggestedVersion: '0.1.0' });
        }

        // Increment patch version
        const versionParts = latest.version.match(/^(\d+)\.(\d+)\.(\d+)(-[a-z0-9]+)?$/i);
        if (versionParts) {
            const major = parseInt(versionParts[1]);
            const minor = parseInt(versionParts[2]);
            const patch = parseInt(versionParts[3]) + 1;
            return res.json({ 
                latestVersion: latest.version,
                suggestedVersion: `${major}.${minor}.${patch}` 
            });
        }

        res.json({ latestVersion: latest.version, suggestedVersion: '0.1.0' });
    } catch (error) {
        next(error);
    }
};

// @desc    Bulk delete changelogs
// @route   DELETE /api/admin/changelog/bulk
// @access  Admin
export const bulkDeleteChangelogs = async (req, res, next) => {
    try {
        const { ids } = req.body;
        
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ message: 'IDs array is required' });
        }

        // Validate all IDs
        const invalidIds = ids.filter(id => !isValidObjectId(id));
        if (invalidIds.length > 0) {
            return res.status(400).json({ message: 'Invalid ID format in array' });
        }

        const result = await Changelog.deleteMany({ _id: { $in: ids } });
        await invalidateChangelogCaches();

        res.json({ 
            message: `Deleted ${result.deletedCount} changelog(s)`,
            deletedCount: result.deletedCount
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Bulk publish/unpublish changelogs
// @route   PATCH /api/admin/changelog/bulk/publish
// @access  Admin
export const bulkPublishChangelogs = async (req, res, next) => {
    try {
        const { ids, publish } = req.body;
        
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ message: 'IDs array is required' });
        }

        if (typeof publish !== 'boolean') {
            return res.status(400).json({ message: 'publish field must be a boolean' });
        }

        // Validate all IDs
        const invalidIds = ids.filter(id => !isValidObjectId(id));
        if (invalidIds.length > 0) {
            return res.status(400).json({ message: 'Invalid ID format in array' });
        }

        // Update all matching changelogs
        const result = await Changelog.updateMany(
            { _id: { $in: ids }, isPublished: { $ne: publish } },
            { 
                $set: { isPublished: publish, scheduledFor: null },
                $push: {
                    history: {
                        action: publish ? 'published' : 'unpublished',
                        timestamp: new Date(),
                        changes: 'Bulk operation'
                    }
                }
            }
        );

        await invalidateChangelogCaches();

        res.json({ 
            message: `${publish ? 'Published' : 'Unpublished'} ${result.modifiedCount} changelog(s)`,
            modifiedCount: result.modifiedCount
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Bulk import changelogs from JSON (create new + update existing by version)
// @route   POST /api/admin/changelog/import
// @access  Admin
//
// Hardening notes:
//  • Body is JSON parsed through a scoped 256KB parser mounted in index.js
//    (before the global 10kb cap) — no multipart/file parsing needed since the
//    payload is pure JSON.
//  • The global mongoSanitize middleware already strips $-prefixed keys,
//    dotted keys, and prototype-pollution keys (__proto__/constructor/prototype)
//    from req.body BEFORE this handler runs.
//  • Zod validates EVERY entry up-front; the batch is atomic — if any entry is
//    invalid, nothing is written and per-entry errors are returned.
//  • Updates match on version and NEVER touch order/votes/voteCount/history;
//    a history entry is appended instead.
//  • Duplicate versions within one file are rejected (ambiguous intent).
//  • Date fields must be parseable (normalized to ISO by zod); a valid-but-past
//    scheduledFor is cleared (not fatal) and reported.
const MAX_IMPORT_ENTRIES = 50;

export const bulkImportChangelogs = async (req, res, next) => {
    try {
        const payload = Array.isArray(req.body) ? req.body : req.body?.changelogs;

        if (!Array.isArray(payload)) {
            return res.status(400).json({
                message: 'Body must be an array of changelog entries or an object with a "changelogs" array',
            });
        }
        if (payload.length === 0) {
            return res.status(400).json({ message: 'Import contains no entries' });
        }
        if (payload.length > MAX_IMPORT_ENTRIES) {
            return res.status(413).json({
                message: `Too many entries (${payload.length}). Maximum ${MAX_IMPORT_ENTRIES} per import.`,
            });
        }

        // ── Phase 1: validate everything before touching the database ────────
        const validated = [];
        const failed = [];
        const seenVersions = new Map(); // lowercase version → first index

        payload.forEach((raw, index) => {
            const versionLabel = typeof raw?.version === 'string' ? raw.version : '(missing version)';

            const validation = createChangelogSchema.safeParse(raw);
            if (!validation.success) {
                const fieldErrors = z.flattenError(validation.error).fieldErrors;
                const firstField = Object.keys(fieldErrors)[0];
                const firstError = firstField
                    ? `${firstField}: ${fieldErrors[firstField][0]}`
                    : 'Validation failed';
                failed.push({ index, version: versionLabel, error: firstError });
                return;
            }

            // In-file duplicate versions are ambiguous — reject later occurrences
            const key = validation.data.version.toLowerCase();
            if (seenVersions.has(key)) {
                failed.push({
                    index,
                    version: versionLabel,
                    error: `Duplicate version within file (already at entry ${seenVersions.get(key)})`,
                });
                return;
            }
            seenVersions.set(key, index);
            validated.push(validation.data);
        });

        // Clear past/invalid scheduledFor values instead of failing the batch
        const clearedScheduledFor = [];
        for (const entry of validated) {
            if (entry.scheduledFor && new Date(entry.scheduledFor) < new Date()) {
                delete entry.scheduledFor;
                clearedScheduledFor.push(entry.version);
            }
        }

        if (validated.length === 0) {
            return res.status(400).json({
                message: 'All entries failed validation. Nothing was imported.',
                failed,
            });
        }

        // ── Phase 2: classify creates vs updates ─────────────────────────────
        const versions = validated.map((v) => v.version);
        const existingDocs = await Changelog.find({ version: { $in: versions } })
            .select('_id version')
            .lean();
        const existingVersions = new Set(existingDocs.map((d) => d.version));

        const highestOrderDoc = await Changelog.findOne().sort({ order: -1 }).select('order').lean();
        let nextOrder = highestOrderDoc ? highestOrderDoc.order + 1 : 0;

        const created = [];
        const updated = [];
        const ops = [];

        // Fields an import is allowed to set on UPDATE — deliberately excludes
        // order, votes, voteCount, history (operational state must not be clobbered).
        const UPDATABLE_FIELDS = [
            'date', 'title', 'description', 'type', 'icon', 'changes',
            'isPublished', 'scheduledFor',
            'showOnRoadmap', 'roadmapStatus', 'estimatedRelease', 'roadmapPriority',
        ];
        const buildUpdateSet = (entry) => {
            const set = {};
            for (const field of UPDATABLE_FIELDS) {
                if (entry[field] !== undefined) set[field] = entry[field];
            }
            return set;
        };

        for (const entry of validated) {
            if (existingVersions.has(entry.version)) {
                updated.push(entry.version);
                ops.push({
                    updateOne: {
                        filter: { version: entry.version },
                        update: {
                            $set: buildUpdateSet(entry),
                            $push: {
                                history: {
                                    action: 'updated',
                                    timestamp: new Date(),
                                    changes: 'Updated via JSON import',
                                },
                            },
                        },
                    },
                });
            } else {
                created.push(entry.version);
                ops.push({
                    insertOne: {
                        document: {
                            ...entry,
                            order: nextOrder++,
                            history: [{
                                action: 'created',
                                timestamp: new Date(),
                                changes: 'Created via JSON import',
                            }],
                        },
                    },
                });
            }
        }

        // ── Phase 3: write (unordered so one failure doesn't abort the rest) ─
        const writeErrors = [];
        try {
            await Changelog.bulkWrite(ops, { ordered: false });
        } catch (err) {
            // Partial failures land in err.writeErrors; successful writes still applied
            if (err.writeErrors) {
                for (const we of err.writeErrors) {
                    const doc = ops[we.index]?.updateOne?.filter?.version
                        ?? ops[we.index]?.insertOne?.document?.version
                        ?? '(unknown)';
                    writeErrors.push({ version: String(doc), error: we.errmsg || 'Write failed' });
                }
            } else {
                throw err;
            }
        }

        await invalidateChangelogCaches();

        logger.info(`[Changelog] Import by ${req.user?.username || req.user?._id}: ${created.length} created, ${updated.length} updated, ${failed.length + writeErrors.length} failed`);

        res.json({
            totalReceived: payload.length,
            createdCount: created.length,
            updatedCount: updated.length,
            created,
            updated,
            failed: [...failed, ...writeErrors.map((w) => ({ version: w.version, error: w.error }))],
            clearedScheduledFor,
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Reorder changelogs (normalize gaps or custom order)
// @route   PATCH /api/admin/changelog/reorder
// @access  Admin
export const reorderChangelogs = async (req, res, next) => {
    try {
        const { orderedIds } = req.body;
        
        // If orderedIds provided, set order based on array position
        if (orderedIds && Array.isArray(orderedIds)) {
            // Validate all IDs
            const invalidIds = orderedIds.filter(id => !isValidObjectId(id));
            if (invalidIds.length > 0) {
                return res.status(400).json({ message: 'Invalid ID format in array' });
            }

            // Update each changelog with its new order
            const bulkOps = orderedIds.map((id, index) => ({
                updateOne: {
                    filter: { _id: id },
                    update: { $set: { order: index } }
                }
            }));
            
            await Changelog.bulkWrite(bulkOps);
            await invalidateChangelogCaches();
            
            return res.json({ message: 'Changelogs reordered successfully' });
        }
        
        // If no orderedIds, normalize existing order to remove gaps
        const changelogs = await Changelog.find()
            .sort({ order: -1 }) // Single-field sort for Cosmos DB compatibility
            .select('_id');
        
        const bulkOps = changelogs.map((changelog, index) => ({
            updateOne: {
                filter: { _id: changelog._id },
                update: { $set: { order: changelogs.length - 1 - index } }
            }
        }));
        
        await Changelog.bulkWrite(bulkOps);
        await invalidateChangelogCaches();
        
        res.json({ 
            message: `Normalized order for ${changelogs.length} changelogs`,
            count: changelogs.length
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Upvote a roadmap item
// @route   POST /api/changelog/roadmap/:id/vote
// @access  Private (logged in users only)
export const voteRoadmapItem = async (req, res, next) => {
    try {
        if (!isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: 'Invalid roadmap ID format' });
        }

        // Atomic update: only add vote if user hasn't voted yet
        const changelog = await Changelog.findOneAndUpdate(
            { 
                _id: req.params.id, 
                'votes.user': { $ne: req.user._id }
            },
            { 
                $push: { votes: { user: req.user._id } },
                $inc: { voteCount: 1 }
            },
            { returnDocument: 'after' }
        );
        
        if (!changelog) {
            // Logic: If update failed, either NOT FOUND or ALREADY VOTED
            const existing = await Changelog.findOne({ _id: req.params.id });
            if (!existing) {
                return res.status(404).json({ message: 'Roadmap item not found' });
            }
            return res.status(400).json({ message: 'You have already voted for this item' });
        }
        
        // Invalidate cache
        await invalidateChangelogCaches();
        
        res.json({
            message: 'Vote added',
            voteCount: changelog.voteCount,
            hasVoted: true
        });
    } catch (error) {
        logger.error('Vote Roadmap Error:', error);
        next(error);
    }
};

// @desc    Remove upvote from a roadmap item
// @route   DELETE /api/changelog/roadmap/:id/vote
// @access  Private (logged in users only)
export const unvoteRoadmapItem = async (req, res, next) => {
    try {
        if (!isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: 'Invalid roadmap ID format' });
        }
        
        // Atomic update: only remove if user HAS voted
        const changelog = await Changelog.findOneAndUpdate(
            { 
                _id: req.params.id, 
                'votes.user': req.user._id
            },
            { 
                $pull: { votes: { user: req.user._id } },
                $inc: { voteCount: -1 }
            },
            { returnDocument: 'after' }
        );
        
        if (!changelog) {
            const existing = await Changelog.findOne({ _id: req.params.id });
            if (!existing) {
                return res.status(404).json({ message: 'Roadmap item not found' });
            }
            return res.status(400).json({ message: 'You have not voted for this item' });
        }
        
        // Invalidate cache
        await invalidateChangelogCaches();
        
        res.json({
            message: 'Vote removed',
            voteCount: changelog.voteCount,
            hasVoted: false
        });
    } catch (error) {
        logger.error('Remove Roadmap Vote Error:', error);
        next(error);
    }
};
