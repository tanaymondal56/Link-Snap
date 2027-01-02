import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Analytics, { ENTRY_TYPE_VALUES } from '../models/Analytics.js';
import { UAParser } from 'ua-parser-js';
import { getUserIP } from '../middleware/strictProxyGate.js';
import { getRedisClient } from '../config/redis.js';
import { isBotRequest } from '../utils/botDetector.js';
import logger from '../utils/logger.js';

/**
 * Extract and sanitize only the hostname from a Referer header (never query strings/paths/tokens).
 * Returns 'direct' when missing, invalid, or non-HTTP(S).
 *
 * @param {string|undefined|null} rawReferer
 * @returns {string}
 */
export const extractReferrerHost = (rawReferer) => {
    if (!rawReferer || typeof rawReferer !== 'string') return 'direct';
    const trimmed = rawReferer.trim();
    if (!trimmed) return 'direct';
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return 'direct';
        }
        const host = parsed.hostname
            .toLowerCase()
            .replace(/^www\./, '')
            .replace(/[^a-z0-9.-]/g, '')
            .slice(0, 120);
        return host || 'direct';
    } catch {
        return 'direct';
    }
};

/**
 * Detect whether the visitor has signaled Global Privacy Control (Sec-GPC: 1)
 * or Do Not Track (DNT: 1).
 *
 * @param {object} req
 * @returns {boolean}
 */
export const isPrivacyRestrictedRequest = (req) => {
    const headers = req?.headers;
    if (!headers || typeof headers !== 'object') return false;
    const gpc = String(headers['sec-gpc'] ?? '').trim();
    const dnt = String(headers.dnt ?? '').trim();
    return gpc === '1' || dnt === '1';
};

/**
 * Derive a daily-rotating HMAC key from server secret + UTC date (YYYY-MM-DD).
 * Because the key rotates every 24h UTC, visitor hashes are un-linkable across days.
 *
 * @param {string} utcDateStr - YYYY-MM-DD UTC date string
 * @returns {Buffer}
 */
export const getDailySaltKey = (utcDateStr) => {
    const masterSecret =
        process.env.ANALYTICS_HASH_SECRET ||
        process.env.JWT_ACCESS_SECRET ||
        process.env.SESSION_SECRET ||
        'linksnap-analytics-dev-salt';
    return crypto
        .createHmac('sha256', masterSecret)
        .update(`analytics-daily-salt:${utcDateStr}`)
        .digest();
};

/**
 * Compute a privacy-preserving, cookieless daily-rotating salted HMAC-SHA256 visitor hash.
 * Raw IP is used transiently in memory only and NEVER persisted.
 * Scoped to the publisher (ownerId) or link (urlId) to prevent cross-publisher correlation.
 *
 * @param {{ rawIp?: string, device?: string, os?: string, browser?: string, scopeId?: string, date?: Date }} params
 * @returns {string|null}
 */
export const computeVisitorHash = ({
    rawIp,
    device = 'Desktop',
    os = 'Unknown',
    browser = 'Unknown',
    scopeId = 'anon',
    date = new Date(),
} = {}) => {
    if (!rawIp || typeof rawIp !== 'string') return null;
    const normalizedIp = rawIp.trim();
    if (!normalizedIp || normalizedIp.toLowerCase() === 'unknown') return null;

    const utcDateStr = (date instanceof Date ? date : new Date(date)).toISOString().slice(0, 10);
    const dailyKey = getDailySaltKey(utcDateStr);
    const fingerprint = `${normalizedIp}|${device}|${os}|${browser}|${String(scopeId)}`;
    // 128-bit truncated HMAC-SHA256 hex digest (32 chars): compact, non-reversible, collision-free per day
    return crypto.createHmac('sha256', dailyKey).update(fingerprint).digest('hex').slice(0, 32);
};

/**
 * Extract ONLY the primary BCP-47 language subtag (e.g., 'en', 'hi', 'fr') from Accept-Language.
 * Never persists region subtags, quality weights, or full header strings.
 *
 * @param {string|undefined|null} rawHeader
 * @returns {string|null}
 */
export const extractPrimaryLanguage = (rawHeader) => {
    if (!rawHeader || typeof rawHeader !== 'string') return null;
    const firstToken = rawHeader.split(',')[0]?.split(';')[0]?.trim().toLowerCase();
    if (!firstToken || firstToken === '*') return null;
    const primary = firstToken.split(/[-_]/)[0];
    if (!primary || !/^[a-z]{2,3}$/.test(primary)) return null;
    return primary;
};

const CONTINENT_NAMES = {
    AF: 'Africa',
    AN: 'Antarctica',
    AS: 'Asia',
    EU: 'Europe',
    NA: 'North America',
    OC: 'Oceania',
    SA: 'South America',
};

// Country -> Continent lookup for fallback when cf-ipcontinent header is absent (and legacy enrichment)
const COUNTRY_TO_CONTINENT = {
    india: 'Asia', china: 'Asia', japan: 'Asia', 'south korea': 'Asia', singapore: 'Asia',
    indonesia: 'Asia', thailand: 'Asia', vietnam: 'Asia', philippines: 'Asia', malaysia: 'Asia',
    pakistan: 'Asia', bangladesh: 'Asia', 'sri lanka': 'Asia', nepal: 'Asia', 'united arab emirates': 'Asia',
    'saudi arabia': 'Asia', israel: 'Asia', turkey: 'Asia', taiwan: 'Asia', 'hong kong': 'Asia',
    qatar: 'Asia', kuwait: 'Asia', oman: 'Asia', bahrain: 'Asia', kazakhstan: 'Asia',
    'united states': 'North America', canada: 'North America', mexico: 'North America',
    'costa rica': 'North America', panama: 'North America', jamaica: 'North America',
    'united kingdom': 'Europe', germany: 'Europe', france: 'Europe', italy: 'Europe', spain: 'Europe',
    netherlands: 'Europe', sweden: 'Europe', norway: 'Europe', denmark: 'Europe', finland: 'Europe',
    switzerland: 'Europe', austria: 'Europe', belgium: 'Europe', ireland: 'Europe', portugal: 'Europe',
    poland: 'Europe', czechia: 'Europe', 'czech republic': 'Europe', romania: 'Europe', greece: 'Europe',
    ukraine: 'Europe', hungary: 'Europe', russia: 'Europe',
    brazil: 'South America', argentina: 'South America', colombia: 'South America', chile: 'South America',
    peru: 'South America', uruguay: 'South America', ecuador: 'South America',
    australia: 'Oceania', 'new zealand': 'Oceania',
    'south africa': 'Africa', nigeria: 'Africa', kenya: 'Africa', egypt: 'Africa', morocco: 'Africa',
    ghana: 'Africa', ethiopia: 'Africa', tanzania: 'Africa',
};

/**
 * Infer continent name from a resolved country name when cf-ipcontinent was not present.
 *
 * @param {unknown} countryName
 * @returns {string|null}
 */
export const inferContinentFromCountry = (countryName) => {
    if (typeof countryName !== 'string') return null;
    const key = countryName.trim().toLowerCase();
    return Object.hasOwn(COUNTRY_TO_CONTINENT, key) ? COUNTRY_TO_CONTINENT[key] : null;
};

/**
 * Normalize Cloudflare edge httpProtocol header to coarse transport protocol.
 *
 * @param {unknown} rawProto
 * @returns {'HTTP/3'|'HTTP/2'|'HTTP/1.1'|null}
 */
export const normalizeHttpProtocol = (rawProto) => {
    if (typeof rawProto !== 'string') return null;
    const upper = rawProto.trim().toUpperCase();
    if (upper.startsWith('HTTP/3') || upper === 'H3') return 'HTTP/3';
    if (upper.startsWith('HTTP/2') || upper === 'H2') return 'HTTP/2';
    if (upper.startsWith('HTTP/1')) return 'HTTP/1.1';
    return null;
};

/**
 * Extract coarse OS family from low-entropy W3C Client Hints header (Sec-CH-UA-Platform).
 * Used as fallback when browsers reduce User-Agent strings.
 *
 * @param {unknown} rawPlatform
 * @returns {string|null}
 */
export const parseClientHintPlatform = (rawPlatform) => {
    if (typeof rawPlatform !== 'string') return null;
    const cleaned = rawPlatform.replace(/^["']|["']$/g, '').trim();
    if (!cleaned || cleaned.toLowerCase() === 'unknown') return null;
    const lower = cleaned.toLowerCase();
    if (lower === 'macos' || lower === 'mac os') return 'macOS';
    if (lower === 'windows') return 'Windows';
    if (lower === 'android') return 'Android';
    if (lower === 'ios') return 'iOS';
    if (lower === 'linux') return 'Linux';
    if (lower === 'chrome os' || lower === 'chromeos') return 'Chrome OS';
    return cleaned.slice(0, 32);
};

/**
 * Map Cloudflare edge cf-ipcontinent 2-letter code to a human-readable continent name.
 *
 * @param {unknown} rawCode
 * @returns {string|null}
 */
export const resolveContinentName = (rawCode) => {
    if (typeof rawCode !== 'string') return null;
    const code = rawCode.trim().toUpperCase();
    return Object.hasOwn(CONTINENT_NAMES, code) ? CONTINENT_NAMES[code] : null;
};

/**
 * Detect coarse in-app WebView family from User-Agent (linear-time substring checks, zero ReDoS).
 * Never stores app versions or session IDs.
 *
 * @param {string|undefined|null} rawUA
 * @returns {'instagram'|'tiktok'|'facebook'|'linkedin'|'whatsapp'|'telegram'|'x'|'snapchat'|'reddit'|'line'|'wechat'|'standalone'}
 */
export const detectInAppBrowser = (rawUA) => {
    if (!rawUA || typeof rawUA !== 'string') return 'standalone';
    const ua = rawUA.slice(0, 500).toLowerCase();

    if (ua.includes('instagram')) return 'instagram';
    if (ua.includes('tiktok') || ua.includes('bytedancewebview') || ua.includes('musical_ly')) return 'tiktok';
    if (ua.includes('fban/') || ua.includes('fbav/') || ua.includes('fb_iab') || ua.includes('fbios') || ua.includes('messengerliteforios')) return 'facebook';
    if (ua.includes('linkedinapp')) return 'linkedin';
    if (ua.includes('whatsapp')) return 'whatsapp';
    if (ua.includes('telegram')) return 'telegram';
    if (ua.includes('twitter') || ua.includes('x-client')) return 'x';
    if (ua.includes('snapchat')) return 'snapchat';
    if (ua.includes('reddit')) return 'reddit';
    if (ua.includes(' line/')) return 'line';
    if (ua.includes('micromessenger')) return 'wechat';

    return 'standalone';
};

const SOCIAL_PREVIEW_SIGNATURES = [
    'facebookexternalhit',
    'meta-externalagent',
    'twitterbot',
    'linkedinbot',
    'slackbot',
    'discordbot',
    'telegrambot',
    'whatsapp',
    'embedly',
    'pinterest',
    'quora link preview',
    'skypeuripreview',
    'vkshare',
    'snapchat',
    'linkpreview',
    'preview',
];

const SEARCH_CRAWLER_SIGNATURES = [
    'googlebot',
    'bingbot',
    'duckduckbot',
    'yandex',
    'baiduspider',
    'applebot',
    'petalbot',
    'slurp',
    'sogou',
    'exabot',
    'seznambot',
    'qwantify',
    'google-extended',
    'bytespider',
    'crawler',
    'spider',
];

const MONITORING_SIGNATURES = [
    'uptimerobot',
    'pingdom',
    'statuscake',
    'datadog',
    'newrelic',
    'site24x7',
    'betterstack',
    'checkly',
    'grafana',
    'prometheus',
    'kube-probe',
    'healthcheck',
    'monitor',
];

/**
 * Classify an automated bot request into a coarse operational category (zero human PII).
 * Returns null for human visitors.
 *
 * @param {string|undefined|null} rawUA
 * @param {boolean} isBot
 * @returns {'search_crawler'|'social_preview'|'monitoring'|'scraper_other'|null}
 */
export const classifyBotCategory = (rawUA, isBot) => {
    if (!isBot) return null;
    if (!rawUA || typeof rawUA !== 'string') return 'scraper_other';
    const ua = rawUA.slice(0, 500).toLowerCase();

    for (const sig of SOCIAL_PREVIEW_SIGNATURES) {
        if (ua.includes(sig)) return 'social_preview';
    }
    for (const sig of MONITORING_SIGNATURES) {
        if (ua.includes(sig)) return 'monitoring';
    }
    for (const sig of SEARCH_CRAWLER_SIGNATURES) {
        if (ua.includes(sig)) return 'search_crawler';
    }
    return 'scraper_other';
};

const ENTRY_TYPE_SET = new Set(ENTRY_TYPE_VALUES);

/**
 * Detect first-party click entry path ('redirect' | 'bio' | 'preview' | 'password' | 'qr').
 * Evaluates raw Referer pathname strictly in memory (never persists referrer paths or usernames).
 *
 * @param {object} req
 * @param {{ explicitEntryType?: string, rawReferer?: string|null, utms?: object, isPasswordUnlocked?: boolean }} [opts]
 * @returns {'redirect'|'bio'|'preview'|'password'|'qr'}
 */
export const detectEntryType = (req, { explicitEntryType, rawReferer = null, utms = null, isPasswordUnlocked = false } = {}) => {
    if (typeof explicitEntryType === 'string' && ENTRY_TYPE_SET.has(explicitEntryType)) {
        return explicitEntryType;
    }
    if (isPasswordUnlocked) {
        return 'password';
    }

    const query = req?.query && typeof req.query === 'object' ? req.query : {};
    if (query.confirm_token || query.confirmed) {
        return 'preview';
    }

    const src = typeof query.src === 'string' ? query.src.trim().toLowerCase() : '';
    const utmMedium = typeof utms?.utmMedium === 'string' ? utms.utmMedium.trim().toLowerCase() : '';
    const utmSource = typeof utms?.utmSource === 'string' ? utms.utmSource.trim().toLowerCase() : '';

    if (src === 'qr' || utmMedium === 'qr' || utmSource === 'qr') {
        return 'qr';
    }
    if (src === 'bio' || utmSource === 'bio') {
        return 'bio';
    }

    if (rawReferer && typeof rawReferer === 'string') {
        try {
            const parsed = new URL(rawReferer.trim());
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                if (parsed.pathname.startsWith('/u/')) {
                    return 'bio';
                }
                if (parsed.pathname.endsWith('+')) {
                    return 'preview';
                }
            }
        } catch {
            // Ignore malformed referer
        }
    }

    return 'redirect';
};

/**
 * Sanitize operational time-redirect rule label/window string (non-PII, max 80 chars).
 *
 * @param {unknown} rawLabel
 * @returns {string|null}
 */
export const sanitizeTimeMatchType = (rawLabel) => {
    if (typeof rawLabel !== 'string') return null;
    let cleaned = '';
    for (let i = 0; i < rawLabel.length && cleaned.length < 80; i++) {
        const code = rawLabel.charCodeAt(i);
        if (code < 0x20 || code === 0x7f) continue;
        const ch = rawLabel[i];
        if (ch === '<' || ch === '>' || ch === '"' || ch === "'" || ch === '`') continue;
        cleaned += ch;
    }
    cleaned = cleaned.trim();
    return cleaned || null;
};

const SOCIAL_DOMAINS = new Set([
    't.co', 'twitter.com', 'x.com', 'facebook.com', 'fb.com', 'instagram.com',
    'linkedin.com', 'lnkd.in', 'reddit.com', 'youtube.com', 'youtu.be',
    'tiktok.com', 'pinterest.com', 'snapchat.com', 'whatsapp.com', 'wa.me',
    't.me', 'telegram.org', 'discord.com', 'discord.gg', 'threads.net',
    'bsky.app', 'mastodon.social', 'quora.com', 'medium.com', 'vk.com', 'weibo.com',
]);

const SEARCH_DOMAINS = new Set([
    'bing.com', 'duckduckgo.com', 'yahoo.com', 'baidu.com', 'yandex.ru',
    'yandex.com', 'ecosia.org', 'brave.com', 'kagi.com', 'startpage.com',
    'perplexity.ai', 'aol.com', 'ask.com', 'naver.com', 'qwant.com', 'google.com',
]);

const EMAIL_DOMAINS = new Set([
    'mail.google.com', 'outlook.live.com', 'outlook.office.com', 'outlook.office365.com',
    'mail.yahoo.com', 'mail.proton.me', 'proton.me', 'fastmail.com', 'mail.zoho.com',
    'mail.icloud.com', 'substack.com', 'mailchimp.com', 'convertkit.com', 'beehiiv.com',
]);

const EMAIL_MEDIUMS = new Set(['email', 'e-mail', 'newsletter', 'mail']);
const SOCIAL_MEDIUMS = new Set(['social', 'social-media', 'social_media', 'sm', 'paid-social', 'paid_social']);
const SEARCH_MEDIUMS = new Set(['organic', 'cpc', 'ppc', 'sem', 'search', 'paid-search', 'paid_search']);

const SOCIAL_SOURCES = new Set([
    'twitter', 'x', 'facebook', 'fb', 'instagram', 'ig', 'linkedin', 'reddit',
    'youtube', 'yt', 'tiktok', 'pinterest', 'whatsapp', 'telegram', 'discord',
    'threads', 'bluesky', 'snapchat',
]);
const SEARCH_SOURCES = new Set(['google', 'bing', 'duckduckgo', 'yahoo', 'baidu', 'yandex', 'brave', 'ecosia', 'perplexity']);
const EMAIL_SOURCES = new Set(['email', 'newsletter', 'mailchimp', 'substack', 'convertkit', 'beehiiv', 'sendgrid', 'resend']);

const matchesDomainSet = (host, domainSet) => {
    if (domainSet.has(host)) return true;
    for (const domain of domainSet) {
        if (host.endsWith(`.${domain}`)) return true;
    }
    return false;
};

const isGoogleSearchHost = (host) => {
    if (host === 'mail.google.com') return false;
    // Matches google.com, google.co.in, google.de, www.google.co.uk, etc. without ReDoS
    return (
        host.startsWith('google.') ||
        host.includes('.google.')
    );
};

/**
 * Derive coarse traffic acquisition channel from sanitized referrer host and optional UTM tags.
 *
 * @param {string|null|undefined} referrerHost
 * @param {string|null|undefined} [utmMedium]
 * @param {string|null|undefined} [utmSource]
 * @returns {'direct'|'social'|'search'|'email'|'referral'}
 */
export const deriveTrafficChannel = (referrerHost, utmMedium = null, utmSource = null) => {
    const medium = typeof utmMedium === 'string' ? utmMedium.trim().toLowerCase() : '';
    if (medium) {
        if (EMAIL_MEDIUMS.has(medium)) return 'email';
        if (SOCIAL_MEDIUMS.has(medium)) return 'social';
        if (SEARCH_MEDIUMS.has(medium)) return 'search';
    }

    const source = typeof utmSource === 'string' ? utmSource.trim().toLowerCase() : '';
    if (source) {
        if (EMAIL_SOURCES.has(source)) return 'email';
        if (SOCIAL_SOURCES.has(source)) return 'social';
        if (SEARCH_SOURCES.has(source)) return 'search';
    }

    const host = typeof referrerHost === 'string' ? referrerHost.trim().toLowerCase() : '';
    if (!host || host === 'direct') return 'direct';

    if (matchesDomainSet(host, EMAIL_DOMAINS)) return 'email';
    if (matchesDomainSet(host, SOCIAL_DOMAINS)) return 'social';
    if (matchesDomainSet(host, SEARCH_DOMAINS) || isGoogleSearchHost(host)) return 'search';

    return 'referral';
};

// Simple linear-time email-like check (avoids ReDoS) to prevent accidental PII storage in UTM tags
const looksLikeEmail = (val) => {
    const atIdx = val.indexOf('@');
    if (atIdx <= 0 || atIdx === val.length - 1) return false;
    const domain = val.slice(atIdx + 1);
    return !domain.includes(' ') && domain.includes('.') && !domain.endsWith('.');
};

/**
 * Sanitize and length-cap a UTM query parameter value.
 * Strips control chars and HTML-unsafe chars, rejects email-like PII values, caps to 100 chars.
 *
 * @param {unknown} rawValue
 * @returns {string|null}
 */
export const sanitizeUtmValue = (rawValue) => {
    const raw = Array.isArray(rawValue) ? rawValue[0] : rawValue;
    if (typeof raw !== 'string') return null;

    // Strip ASCII control chars and HTML-unsafe punctuation
    let cleaned = '';
    for (let i = 0; i < raw.length && cleaned.length < 200; i++) {
        const code = raw.charCodeAt(i);
        if (code < 0x20 || code === 0x7f) continue;
        const ch = raw[i];
        if (ch === '<' || ch === '>' || ch === '"' || ch === "'" || ch === '`') continue;
        cleaned += ch;
    }

    cleaned = cleaned.trim().slice(0, 100);
    if (!cleaned || looksLikeEmail(cleaned)) return null;
    return cleaned;
};

/**
 * Extract sanitized UTM attribution parameters from click query string (with fallback to destination URL).
 * Strictly ignores cross-site ad click IDs (fbclid, gclid, msclkid, etc.).
 *
 * @param {object} req
 * @param {string|null|undefined} [destinationUrl]
 * @returns {{ utmSource: string|null, utmMedium: string|null, utmCampaign: string|null, utmTerm: string|null, utmContent: string|null }}
 */
export const extractUtmParams = (req, destinationUrl = null) => {
    const query = req?.query && typeof req.query === 'object' ? req.query : {};
    let destParams = null;

    if (destinationUrl && typeof destinationUrl === 'string') {
        try {
            const parsed = new URL(destinationUrl);
            destParams = parsed.searchParams;
        } catch {
            destParams = null;
        }
    }

    const pick = (key) => {
        const fromReq = sanitizeUtmValue(query[key]);
        if (fromReq) return fromReq;
        if (destParams) {
            return sanitizeUtmValue(destParams.get(key));
        }
        return null;
    };

    return {
        utmSource: pick('utm_source'),
        utmMedium: pick('utm_medium'),
        utmCampaign: pick('utm_campaign'),
        utmTerm: pick('utm_term'),
        utmContent: pick('utm_content'),
    };
};

/**
 * Sanitize Cloudflare edge GeoIP string headers (cf-ipcity, cf-region).
 *
 * @param {unknown} rawValue
 * @param {number} [maxLen=100]
 * @returns {string|null}
 */
export const sanitizeGeoHeader = (rawValue, maxLen = 100) => {
    if (typeof rawValue !== 'string') return null;
    let decoded = rawValue;
    if (decoded.includes('%')) {
        try {
            decoded = decodeURIComponent(decoded);
        } catch {
            // Keep original if malformed percent-encoding
        }
    }
    let cleaned = '';
    for (let i = 0; i < decoded.length && cleaned.length < maxLen; i++) {
        const code = decoded.charCodeAt(i);
        if (code < 0x20 || code === 0x7f) continue;
        const ch = decoded[i];
        if (ch === '<' || ch === '>' || ch === '"' || ch === "'") continue;
        cleaned += ch;
    }
    cleaned = cleaned.trim();
    if (!cleaned || cleaned.toLowerCase() === 'unknown' || cleaned === 'XX') return null;
    return cleaned;
};

/**
 * Sanitize and validate Cloudflare cf-timezone IANA timezone header.
 *
 * @param {unknown} rawTz
 * @returns {string|null}
 */
export const sanitizeTimezoneHeader = (rawTz) => {
    if (typeof rawTz !== 'string') return null;
    const trimmed = rawTz.trim().slice(0, 64);
    if (!trimmed || !/^[A-Za-z0-9_/+.-]+$/.test(trimmed)) return null;
    try {
        Intl.DateTimeFormat(undefined, { timeZone: trimmed });
        return trimmed;
    } catch {
        return null;
    }
};

// Buffer configuration
const BATCH_SIZE = 100;
const FLUSH_INTERVAL = 5000; // 5 seconds
const MAX_REDIS_QUEUE_LEN = 50000;
const REDIS_QUEUE_TTL_SEC = 24 * 60 * 60; // 24h safety TTL
const MAX_MEMORY_BUFFER = 10000;
const VERSION_KEY_TTL_SEC = 86400; // 24h version counter safety TTL

const PERMANENT_MONGO_CODES = new Set([2, 14, 121, 11000, 11001, 16755]);
const PERMANENT_ERROR_NAMES = new Set(['ValidationError', 'CastError', 'StrictModeError']);

let isFlushing = false;
let analyticsBuffer = []; // Fallback for single-pod mode
let flushTimer = null;

const REDIS_QUEUE_KEY = 'ls:analytics:queue';

/**
 * Filter a failed insertMany batch down to only transiently failed items.
 * Never re-queues already-inserted documents or permanent validation/duplicate poison pills.
 */
const extractRetryableItems = (items, dbError) => {
    if (!Array.isArray(items) || items.length === 0) return [];

    if (Array.isArray(dbError?.writeErrors) && dbError.writeErrors.length > 0) {
        const retryable = [];
        for (const we of dbError.writeErrors) {
            if (PERMANENT_MONGO_CODES.has(we.code)) continue;
            if (typeof we.index === 'number' && we.index >= 0 && we.index < items.length) {
                retryable.push(items[we.index]);
            }
        }
        return retryable;
    }

    if (PERMANENT_ERROR_NAMES.has(dbError?.name) || PERMANENT_MONGO_CODES.has(dbError?.code)) {
        return [];
    }

    // Transient network/server failure affecting the entire batch
    return items;
};

/**
 * Bump O(1) Redis version counters for flushed URLs and owners in a single batched pipeline
 * so both individual link analytics and account-wide overview caches immediately reflect fresh clicks.
 */
const bumpAnalyticsCacheVersions = async (redis, insertedDocs) => {
    if (!redis || !Array.isArray(insertedDocs) || insertedDocs.length === 0) return;

    const urlIds = new Set();
    const ownerIds = new Set();
    for (const doc of insertedDocs) {
        if (doc?.urlId) urlIds.add(String(doc.urlId));
        if (doc?.ownerId) ownerIds.add(String(doc.ownerId));
    }

    if (urlIds.size === 0 && ownerIds.size === 0) return;

    try {
        const pipe = redis.pipeline();
        for (const uid of urlIds) {
            const key = `ls:analytics:urlver:${uid}`;
            pipe.incr(key);
            pipe.expire(key, VERSION_KEY_TTL_SEC);
        }
        for (const oid of ownerIds) {
            const key = `ls:analytics:ver:${oid}`;
            pipe.incr(key);
            pipe.expire(key, VERSION_KEY_TTL_SEC);
        }
        await pipe.exec();
    } catch (err) {
        logger.warn(`[Analytics] Failed to bump Redis cache versions after flush: ${err.message}`);
    }
};

const flushBuffer = async () => {
    if (isFlushing) return;
    isFlushing = true;

    const redis = getRedisClient();

    try {
        if (redis) {
            let drainedBatches = 0;
            const MAX_DRAIN_BATCHES = 10; // Drain up to 1,000 items per flush tick
            const allInsertedDocs = [];

            while (drainedBatches < MAX_DRAIN_BATCHES) {
                const items = await redis.lpop(REDIS_QUEUE_KEY, BATCH_SIZE);
                if (!items || items.length === 0) break;

                const bufferToInsert = [];
                const serializedItems = [];
                for (const item of items) {
                    try {
                        const parsed = typeof item === 'string' ? JSON.parse(item) : item;
                        if (parsed && typeof parsed === 'object') {
                            bufferToInsert.push(parsed);
                            serializedItems.push(typeof item === 'string' ? item : JSON.stringify(parsed));
                        }
                    } catch (e) {
                        logger.error(`[Analytics] Failed to parse queued item: ${e.message}`);
                    }
                }

                if (bufferToInsert.length > 0) {
                    try {
                        await Analytics.insertMany(bufferToInsert, { ordered: false });
                        allInsertedDocs.push(...bufferToInsert);
                    } catch (dbError) {
                        const retryableRaw = extractRetryableItems(serializedItems, dbError);
                        const dropped = serializedItems.length - retryableRaw.length;
                        logger.error(
                            `[Analytics] DB insert failed (${dbError.message}). Re-queuing ${retryableRaw.length} transient item(s), dropping/already-inserted ${dropped}.`
                        );
                        // Partial ordered:false inserts may have inserted some docs; bump versions defensively
                        if (Array.isArray(dbError?.insertedDocs) && dbError.insertedDocs.length > 0) {
                            allInsertedDocs.push(...dbError.insertedDocs);
                        }
                        if (retryableRaw.length > 0) {
                            const restorePipe = redis.pipeline();
                            restorePipe.lpush(REDIS_QUEUE_KEY, ...retryableRaw);
                            restorePipe.ltrim(REDIS_QUEUE_KEY, -MAX_REDIS_QUEUE_LEN, -1);
                            restorePipe.expire(REDIS_QUEUE_KEY, REDIS_QUEUE_TTL_SEC);
                            await restorePipe.exec();
                            break;
                        }
                    }
                }
                drainedBatches++;
            }

            if (allInsertedDocs.length > 0) {
                await bumpAnalyticsCacheVersions(redis, allInsertedDocs);
            }
        } else {
            if (analyticsBuffer.length > 0) {
                const bufferToInsert = [...analyticsBuffer];
                analyticsBuffer = []; // Clear local buffer immediately

                try {
                    await Analytics.insertMany(bufferToInsert, { ordered: false });
                } catch (dbError) {
                    const retryable = extractRetryableItems(bufferToInsert, dbError);
                    const dropped = bufferToInsert.length - retryable.length;
                    logger.error(
                        `[Analytics] DB insert failed (${dbError.message}). Restoring ${retryable.length} transient item(s) to memory, dropping/already-inserted ${dropped}.`
                    );
                    if (retryable.length > 0) {
                        analyticsBuffer.unshift(...retryable);
                        if (analyticsBuffer.length > MAX_MEMORY_BUFFER) {
                            analyticsBuffer.length = MAX_MEMORY_BUFFER;
                        }
                    }
                }
            }
        }
    } catch (error) {
        logger.error(`[Analytics] Flush Error: ${error.message}`);
    } finally {
        isFlushing = false;
    }
};

// Start the flush timer (unref to prevent event loop blocking)
const startFlushTimer = () => {
    if (!flushTimer) {
        flushTimer = setInterval(flushBuffer, FLUSH_INTERVAL).unref();
    }
};

startFlushTimer();

const uaCache = new Map();
const MAX_UA_CACHE = 1000;

const parseUserAgent = (ua) => {
    if (!ua) return { browser: 'Unknown', os: 'Unknown', device: 'Desktop', deviceVendor: null };
    const cached = uaCache.get(ua);
    if (cached) return cached;

    const parser = new UAParser(ua);
    const browser = parser.getBrowser();
    const os = parser.getOS();
    const device = parser.getDevice();

    const rawOsName = String(os.name || 'Unknown').slice(0, 64);
    const normalizedOs = rawOsName === 'Mac OS' ? 'macOS' : rawOsName;
    const rawVendor = device.vendor ? String(device.vendor).trim().slice(0, 64) || null : null;
    // Infer coarse Apple brand for macOS/iOS/iPadOS where desktop/mobile UA omits vendor token
    const inferredVendor =
        rawVendor ||
        (['macOS', 'iOS', 'iPadOS'].includes(normalizedOs) ? 'Apple' : null);

    const parsed = {
        browser: String(browser.name || 'Unknown').slice(0, 64),
        os: normalizedOs,
        device: String(
            device.type ? (device.type.charAt(0).toUpperCase() + device.type.slice(1)) : 'Desktop'
        ).slice(0, 32),
        // Coarse hardware brand only (e.g. Apple, Samsung, Google) — NEVER model numbers or build IDs
        deviceVendor: inferredVendor,
    };

    if (uaCache.size >= MAX_UA_CACHE) {
        const firstKey = uaCache.keys().next().value;
        uaCache.delete(firstKey);
    }
    uaCache.set(ua, parsed);
    return parsed;
};

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

/**
 * Build a privacy-by-design Analytics document payload from a click request.
 * Strictly NEVER stores raw IP addresses or raw User-Agent strings.
 * Honors Sec-GPC: 1 and DNT: 1 by setting privacyRestricted: true and omitting
 * visitorHash, city, region, timezone, language, and deviceVendor.
 *
 * @param {string|object} urlId
 * @param {object} req
 * @param {{ deviceMatchType?: string|null, timeMatchType?: string|null, entryType?: string, isPasswordUnlocked?: boolean, ownerId?: string|object|null, isBot?: boolean, destinationUrl?: string|null, now?: Date }} [extras]
 * @returns {object}
 */
export const buildAnalyticsRecord = (urlId, req, extras = {}) => {
    const headers = req?.headers || {};
    const now = extras.now instanceof Date ? extras.now : new Date();

    // Security: Truncate raw UA to prevent ReDoS; parse into coarse families only (never persist raw UA)
    const rawUA = typeof headers['user-agent'] === 'string' ? headers['user-agent'].substring(0, 500) : '';
    const parsedUA = parseUserAgent(rawUA);
    const browser = parsedUA.browser;
    // Fall back to low-entropy W3C Sec-CH-UA-Platform / Sec-CH-UA-Mobile when UA is reduced
    const hintOs = parseClientHintPlatform(headers['sec-ch-ua-platform']);
    const os = parsedUA.os !== 'Unknown' ? parsedUA.os : (hintOs || 'Unknown');
    const hintMobile = String(headers['sec-ch-ua-mobile'] || '').trim() === '?1';
    const device = parsedUA.device === 'Desktop' && hintMobile ? 'Mobile' : parsedUA.device;
    const parsedVendor = parsedUA.deviceVendor || (['macOS', 'iOS', 'iPadOS'].includes(os) ? 'Apple' : null);

    // Honor Global Privacy Control (Sec-GPC: 1) & Do Not Track (DNT: 1)
    const privacyRestricted = isPrivacyRestrictedRequest(req);

    // Normalize optional ownerId safely (prevent CastError poison pills)
    const rawOwnerId = extras.ownerId;
    const ownerId = rawOwnerId && mongoose.Types.ObjectId.isValid(rawOwnerId)
        ? String(rawOwnerId)
        : null;

    // Privacy-preserving daily-rotating salted HMAC-SHA256 visitor hash (raw IP used transiently in memory only)
    const rawIp = privacyRestricted ? null : getUserIP(req);
    const visitorHash = privacyRestricted
        ? null
        : computeVisitorHash({
            rawIp,
            device,
            os,
            browser,
            scopeId: ownerId || String(urlId),
            date: now,
        });

    // Coarse GeoIP from Cloudflare edge headers (0ms CPU lookup, zero GPS)
    const cfCountry = headers['cf-ipcountry'];
    let resolvedCountry = 'Unknown';
    if (cfCountry && typeof cfCountry === 'string' && cfCountry.toUpperCase() !== 'XX') {
        const upperCode = cfCountry.trim().toUpperCase();
        try {
            resolvedCountry = regionNames.of(upperCode) || upperCode;
        } catch {
            resolvedCountry = upperCode;
        }
    }
    resolvedCountry = String(resolvedCountry).slice(0, 100);
    const continent =
        resolveContinentName(headers['cf-ipcontinent']) ||
        inferContinentFromCountry(resolvedCountry);
    const httpProtocol = normalizeHttpProtocol(headers['cf-http-protocol']);

    // Strictly omit granular fields + hardware brand under Sec-GPC: 1 / DNT: 1
    const region = privacyRestricted ? null : sanitizeGeoHeader(headers['cf-region'], 100);
    const city = privacyRestricted ? null : sanitizeGeoHeader(headers['cf-ipcity'], 100);
    const timezone = privacyRestricted ? null : sanitizeTimezoneHeader(headers['cf-timezone']);
    const language = privacyRestricted ? null : extractPrimaryLanguage(headers['accept-language']);
    const deviceVendor = privacyRestricted ? null : parsedVendor;
    const inAppBrowser = privacyRestricted ? 'standalone' : detectInAppBrowser(rawUA);

    // Referrer hostname (in-memory path check ONLY for entryType; never persist paths/usernames)
    const rawReferer = typeof req?.get === 'function'
        ? req.get('referer')
        : (headers.referer || headers.referrer);
    const referrer = extractReferrerHost(rawReferer);
    const utms = extractUtmParams(req, extras.destinationUrl);
    const channel = deriveTrafficChannel(referrer, utms.utmMedium, utms.utmSource);
    const entryType = detectEntryType(req, {
        explicitEntryType: extras.entryType,
        rawReferer,
        utms,
        isPasswordUnlocked: Boolean(extras.isPasswordUnlocked),
    });

    const isBot = typeof extras.isBot === 'boolean' ? extras.isBot : isBotRequest(req);
    const botCategory = classifyBotCategory(rawUA, isBot);
    const timeMatchType = sanitizeTimeMatchType(extras.timeMatchType);

    return {
        urlId,
        ownerId,
        timestamp: now,
        visitorHash,
        privacyRestricted,
        browser,
        os,
        device,
        deviceVendor,
        inAppBrowser,
        language,
        continent,
        country: resolvedCountry,
        region,
        city,
        timezone,
        deviceMatchType: extras.deviceMatchType || null,
        timeMatchType,
        entryType,
        referrer,
        channel,
        utmSource: utms.utmSource,
        utmMedium: utms.utmMedium,
        utmCampaign: utms.utmCampaign,
        utmTerm: utms.utmTerm,
        utmContent: utms.utmContent,
        httpProtocol,
        isBot,
        botCategory,
    };
};

export const trackVisit = async (urlId, req, extras = {}) => {
    try {
        const analyticsData = buildAnalyticsRecord(urlId, req, extras);

        const redis = getRedisClient();

        if (redis) {
            // Push to Redis queue with bounded length (LTRIM) and 24h safety TTL in 1 pipeline roundtrip
            const pipe = redis.pipeline();
            pipe.rpush(REDIS_QUEUE_KEY, JSON.stringify(analyticsData));
            pipe.ltrim(REDIS_QUEUE_KEY, -MAX_REDIS_QUEUE_LEN, -1);
            pipe.expire(REDIS_QUEUE_KEY, REDIS_QUEUE_TTL_SEC);
            const pipeRes = await pipe.exec();
            const first = Array.isArray(pipeRes) ? pipeRes[0] : null;
            const length = Number(Array.isArray(first) ? first[1] : first) || 0;
            if (length >= BATCH_SIZE && !isFlushing) {
                flushBuffer().catch((err) => logger.error(`[Analytics] Triggered flush error: ${err.message}`));
            }
        } else {
            // Fallback to memory with emergency OOM cap (max 10,000 items)
            if (analyticsBuffer.length < MAX_MEMORY_BUFFER) {
                analyticsBuffer.push(analyticsData);
            }
            if (analyticsBuffer.length >= BATCH_SIZE && !isFlushing) {
                flushBuffer().catch((err) => logger.error(`[Analytics] Triggered memory flush error: ${err.message}`));
            }
        }
    } catch (error) {
        logger.error(`[Analytics] Tracking Error: ${error.message}`);
    }
};

/**
 * Flush all pending analytics records to DB and stop the timer.
 * Call this during graceful shutdown to prevent data loss.
 */
export const flushAnalyticsAndStop = async () => {
    if (flushTimer) {
        clearInterval(flushTimer);
        flushTimer = null;
    }
    await flushBuffer();
};
