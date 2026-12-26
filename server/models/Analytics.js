import mongoose from 'mongoose';

const analyticsSchema = new mongoose.Schema({
    urlId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Url',
        required: true,
    },
    timestamp: {
        type: Date,
        default: Date.now,
    },
    ip: {
        type: String,
    },
    userAgent: {
        type: String,
    },
    browser: {
        type: String,
    },
    os: {
        type: String,
    },
    device: {
        type: String,
    },
    country: {
        type: String,
    },
    city: {
        type: String,
    },
    // Device-based redirect tracking (null if not using device targeting)
    deviceMatchType: {
        type: String,
        enum: ['ios', 'android', 'mobile', 'tablet', 'desktop', 'mobile_fallback', 'fallback', 'time_redirect', 'edge_cached', 'bulk_import', null],
        default: null,
    },
    // Sanitized referrer hostname (or 'direct') — never stores query strings/tokens
    referrer: {
        type: String,
        default: null,
        maxlength: 120,
    },
    // Whether the visitor matched bot detection heuristics
    isBot: {
        type: Boolean,
        default: false,
    },
});

// Index for faster aggregation by URL and Date
analyticsSchema.index({ urlId: 1, timestamp: -1 });

// TTL index for automatic cleanup of old analytics data (90 days)
// Note: This is a fallback cleanup. Business/Pro retention is handled in queries.
// Azure Cosmos DB compatible TTL index
analyticsSchema.index({ timestamp: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

const Analytics = mongoose.model('Analytics', analyticsSchema);

export default Analytics;
