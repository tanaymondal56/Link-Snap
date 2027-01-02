import mongoose from 'mongoose';
import logger from '../utils/logger.js';

// Maximum storage retention for raw click analytics events: 730 days (24 months).
// Satisfies Pro (365d) & Business (730d) retention, CNIL <=25-month cookieless ceiling,
// and GDPR Art. 5(1)(e) / India DPDP Rule 8 storage-limitation obligations.
export const ANALYTICS_MAX_TTL_DAYS = 730;
export const ANALYTICS_MAX_TTL_SECONDS = ANALYTICS_MAX_TTL_DAYS * 24 * 60 * 60;

export const IN_APP_BROWSER_VALUES = [
    'instagram',
    'tiktok',
    'facebook',
    'linkedin',
    'whatsapp',
    'telegram',
    'x',
    'snapchat',
    'reddit',
    'line',
    'wechat',
    'standalone',
];

export const BOT_CATEGORY_VALUES = [
    'search_crawler',
    'social_preview',
    'monitoring',
    'scraper_other',
    null,
];

export const ENTRY_TYPE_VALUES = [
    'redirect',
    'bio',
    'preview',
    'password',
    'qr',
];

export const HTTP_PROTOCOL_VALUES = [
    'HTTP/3',
    'HTTP/2',
    'HTTP/1.1',
    null,
];

const analyticsSchema = new mongoose.Schema({
    urlId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Url',
        required: true,
    },
    // Link owner reference for O(log N) account-wide overview queries (null for anonymous/legacy clicks)
    ownerId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null,
    },
    timestamp: {
        type: Date,
        default: Date.now,
    },
    // Privacy-preserving daily-rotating salted HMAC-SHA256 digest (null when Sec-GPC/DNT is active)
    // Raw visitor IP addresses and raw User-Agent strings are strictly forbidden from Analytics storage.
    visitorHash: {
        type: String,
        default: null,
        maxlength: 64,
    },
    // True when visitor sent Sec-GPC: 1 or DNT: 1 (omits visitorHash, city, region, timezone, language, deviceVendor)
    privacyRestricted: {
        type: Boolean,
        default: false,
    },
    // Coarse technology families only (no high-entropy version/build/model strings)
    browser: {
        type: String,
        default: 'Unknown',
        maxlength: 64,
    },
    os: {
        type: String,
        default: 'Unknown',
        maxlength: 64,
    },
    device: {
        type: String,
        default: 'Desktop',
        maxlength: 32,
    },
    // Coarse hardware vendor brand (e.g., Apple, Samsung, Google); strictly omitted under Sec-GPC/DNT
    deviceVendor: {
        type: String,
        default: null,
        maxlength: 64,
    },
    // Coarse in-app WebView family or 'standalone' (never app versions/session IDs)
    inAppBrowser: {
        type: String,
        enum: IN_APP_BROWSER_VALUES,
        default: 'standalone',
    },
    // Primary BCP-47 language subtag only (e.g., 'en', 'hi', 'fr'), never full Accept-Language header
    language: {
        type: String,
        default: null,
        maxlength: 8,
    },
    // Coarse Cloudflare edge GeoIP attributes (no GPS / precise coordinates)
    continent: {
        type: String,
        default: null,
        maxlength: 32,
    },
    country: {
        type: String,
        default: 'Unknown',
        maxlength: 100,
    },
    region: {
        type: String,
        default: null,
        maxlength: 100,
    },
    city: {
        type: String,
        default: null,
        maxlength: 100,
    },
    timezone: {
        type: String,
        default: null,
        maxlength: 64,
    },
    // Device-based / time-based redirect tracking (null if standard redirect)
    deviceMatchType: {
        type: String,
        enum: ['ios', 'android', 'mobile', 'tablet', 'desktop', 'mobile_fallback', 'fallback', 'time_redirect', 'edge_cached', 'bulk_import', null],
        default: null,
    },
    // Operational time-based redirect rule label/window (non-PII)
    timeMatchType: {
        type: String,
        default: null,
        maxlength: 80,
    },
    // Operational click entry source
    entryType: {
        type: String,
        enum: ENTRY_TYPE_VALUES,
        default: 'redirect',
    },
    // Sanitized lowercase referrer hostname (or 'direct') — never stores paths/query strings/tokens
    referrer: {
        type: String,
        default: 'direct',
        maxlength: 120,
    },
    // Derived coarse acquisition channel
    channel: {
        type: String,
        enum: ['direct', 'social', 'search', 'email', 'referral'],
        default: 'direct',
    },
    // Sanitized, length-capped UTM campaign attribution parameters (never cross-site click IDs)
    utmSource: {
        type: String,
        default: null,
        maxlength: 100,
    },
    utmMedium: {
        type: String,
        default: null,
        maxlength: 100,
    },
    utmCampaign: {
        type: String,
        default: null,
        maxlength: 100,
    },
    utmTerm: {
        type: String,
        default: null,
        maxlength: 100,
    },
    utmContent: {
        type: String,
        default: null,
        maxlength: 100,
    },
    // Coarse network transport protocol from Cloudflare edge (non-PII)
    httpProtocol: {
        type: String,
        enum: HTTP_PROTOCOL_VALUES,
        default: null,
    },
    // Whether the visitor matched bot detection heuristics + coarse bot category
    isBot: {
        type: Boolean,
        default: false,
    },
    botCategory: {
        type: String,
        enum: BOT_CATEGORY_VALUES,
        default: null,
    },
});

// Compound index for individual link aggregations & legacy overview fallback
analyticsSchema.index({ urlId: 1, timestamp: -1 });

// Compound index for O(log N) account-wide overview aggregations
analyticsSchema.index({ ownerId: 1, timestamp: -1 });

// TTL index for automatic storage-limitation cleanup (730 days / 24 months max)
// Tier-specific retention (Free 30d, Pro 365d, Business 730d) is enforced in query clamping.
analyticsSchema.index({ timestamp: 1 }, { expireAfterSeconds: ANALYTICS_MAX_TTL_SECONDS });

const Analytics = mongoose.model('Analytics', analyticsSchema);

// Gracefully update an existing 90-day timestamp_1 TTL index in-place via collMod
// if an older deployment raises MongoDB IndexOptionsConflict (Error 85).
Analytics.on('index', (err) => {
    if (!err) return;
    if (err.code === 85 && mongoose.connection?.readyState === 1 && mongoose.connection?.db) {
        mongoose.connection.db
            .command({
                collMod: Analytics.collection.collectionName,
                index: {
                    keyPattern: { timestamp: 1 },
                    expireAfterSeconds: ANALYTICS_MAX_TTL_SECONDS,
                },
            })
            .then(() => {
                logger.info(`[Analytics] Updated timestamp_1 TTL index to ${ANALYTICS_MAX_TTL_DAYS} days via collMod.`);
            })
            .catch((modErr) => {
                logger.warn(`[Analytics] Failed to collMod timestamp_1 TTL index: ${modErr.message}`);
            });
    } else {
        logger.warn(`[Analytics] Index build notice: ${err.message}`);
    }
});

export default Analytics;
