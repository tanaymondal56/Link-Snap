/**
 * Edge Analytics Controller
 * 
 * Handles analytics tracking from Nginx edge proxy mirror requests.
 * This allows caching redirects while still capturing 100% of clicks.
 * 
 * Flow:
 * 1. User clicks short URL (e.g., /abc123)
 * 2. Nginx serves cached redirect (fast!)
 * 3. Nginx mirrors request to /api/analytics/track/abc123 (async)
 * 4. This controller records the click (fire-and-forget)
 * 
 * Headers passed from Nginx:
 * - X-Real-IP: Original client IP
 * - User-Agent: Browser info
 * - Referer: Where they came from
 * - X-Short-Code: The short URL path
 */

import Url from '../models/Url.js';
import { trackVisit } from '../services/analyticsService.js';
import { getUserIP } from '../middleware/strictProxyGate.js';

/**
 * Track a click from edge proxy mirror
 * POST /api/analytics/track/:shortCode
 * 
 * This is called asynchronously by Nginx for every redirect request,
 * regardless of cache status. Responds immediately (204) to not block.
 */
export const trackEdgeClick = async (req, res) => {
    // Respond immediately - fire and forget pattern
    res.status(204).end();

    try {
        // Extract short code from path (remove leading slash if present)
        let shortCode = req.params.shortCode || req.headers['x-short-code'] || '';
        shortCode = shortCode.replace(/^\/+/, '');

        if (!shortCode || shortCode.length < 4 || shortCode.length > 12) {
            console.warn('[EdgeAnalytics] Invalid short code:', shortCode);
            return;
        }

        // Find the URL by shortId or customAlias
        const url = await Url.findOne({
            $or: [
                { shortId: shortCode },
                { customAlias: shortCode }
            ],
            isActive: { $ne: false }
        }).select('_id shortId createdBy originalUrl').lean();

        if (!url) {
            // URL not found - might be deleted or invalid
            // Don't log error as this could be attack traffic
            return;
        }

        // Create a mock request object preserving privacy-safe geo/client-hint/GPC headers
        const realIP = getUserIP(req);
        const mockReq = {
            headers: {
                'user-agent': req.headers['user-agent'] || 'Unknown',
                'referer': req.headers['referer'] || '',
                'accept-language': req.headers['accept-language'] || '',
                'sec-ch-ua-platform': req.headers['sec-ch-ua-platform'] || '',
                'sec-ch-ua-mobile': req.headers['sec-ch-ua-mobile'] || '',
                'sec-gpc': req.headers['sec-gpc'] || '',
                'dnt': req.headers['dnt'] || '',
                'cf-ipcountry': req.headers['cf-ipcountry'] || '',
                'cf-ipcity': req.headers['cf-ipcity'] || '',
                'cf-region': req.headers['cf-region'] || '',
                'cf-ipcontinent': req.headers['cf-ipcontinent'] || '',
                'cf-timezone': req.headers['cf-timezone'] || '',
                'cf-http-protocol': req.headers['cf-http-protocol'] || '',
            },
            query: req.query || {},
            realUserIP: realIP  // Used by getUserIP() for analytics
        };

        // Track the visit using existing analytics service
        // This uses the buffered insert for efficiency
        await trackVisit(url._id, mockReq, {
            deviceMatchType: 'edge_cached',  // Mark as edge-cached for analytics filtering
            ownerId: url.createdBy || null,
            destinationUrl: url.originalUrl || null,
        });

        // console.log(`[EdgeAnalytics] Tracked click for ${shortCode}`);

    } catch (error) {
        // Silent fail - analytics shouldn't break anything
        console.error('[EdgeAnalytics] Error:', error.message);
    }
};

export const trackBulkClicks = async (req, res) => {
    // Respond immediately
    res.status(202).json({ message: 'Processing', count: req.body.clicks?.length || 0 });

    try {
        const { clicks } = req.body;
        if (!Array.isArray(clicks) || clicks.length === 0) return;

        // Limit to prevent abuse
        const limitedClicks = clicks.slice(0, 1000);

        // Fix N+1: Run ONE MongoDB query for all unique shortCodes
        const uniqueCodes = [...new Set(limitedClicks.map(c => c.shortCode).filter(Boolean))];
        if (uniqueCodes.length === 0) return;

        const urls = await Url.find({
            $or: [
                { shortId: { $in: uniqueCodes } },
                { customAlias: { $in: uniqueCodes } }
            ]
        }).select('_id shortId customAlias').lean();

        // Build a lookup map for O(1) access
        const urlMap = {};
        for (const url of urls) {
            if (url.shortId)     urlMap[url.shortId]     = url;
            if (url.customAlias) urlMap[url.customAlias] = url;
        }

        // Process clicks using the lookup map
        for (const click of limitedClicks) {
            const { shortCode, ip, userAgent, referer } = click;

            if (!shortCode) continue;

            const url = urlMap[shortCode];
            if (!url) continue;

            const mockReq = {
                headers: {
                    'user-agent': userAgent || 'Unknown',
                    'referer': referer || ''
                },
                realUserIP: ip || 'unknown'  // Used by getUserIP() for analytics
            };

            await trackVisit(url._id, mockReq, { deviceMatchType: 'bulk_import' });
        }

    } catch (error) {
        console.error('[EdgeAnalytics] Bulk Error:', error.message);
    }
};
