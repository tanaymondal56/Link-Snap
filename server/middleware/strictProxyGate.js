/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * STRICT PROXY GATE MIDDLEWARE
 * ═══════════════════════════════════════════════════════════════════════════════
 * 
 * Security middleware that ensures ALL requests come through authorized proxies.
 * This is part of the Azure → AWS migration architecture where:
 * 
 *   Users → Azure (Nginx) → Tailscale VPN → AWS (This Server)
 * 
 * SECURITY LAYERS:
 * ─────────────────
 * 1. Secret Token Validation - X-LinkSnap-Proxy-Secret header
 * 2. IP Whitelist - Only trusted Tailscale IPs (TRUSTED_PROXY_IPS)
 * 3. Tailscale Subnet - Validates 100.64.0.0/10 subnet
 * 4. Real User IP Extraction - For rate limiting & banning
 * 
 * FEATURES:
 * ─────────
 * ✓ Toggle on/off via PROXY_GATE_ENABLED env var
 * ✓ Multiple proxy IPs (comma-separated)
 * ✓ Health check endpoint bypass (/health)
 * ✓ Real user IP passthrough for rate limiting
 * ✓ Startup config validation
 * 
 * ENVIRONMENT VARIABLES:
 * ──────────────────────
 * PROXY_GATE_ENABLED  - 'true' to enable, 'false' for local dev (default: false)
 * PROXY_SECRET        - 64-char hex secret (must match Nginx config)
 * TRUSTED_PROXY_IPS   - Comma-separated Tailscale IPs (e.g., "100.90.234.100,100.90.234.101")
 * REAL_IP_HEADER      - Header name for real user IP (default: 'cf-connecting-ip')
 * 
 * USAGE:
 * ──────
 * In server/index.js:
 *   import { strictProxyGate, validateProxyGateConfig } from './middleware/strictProxyGate.js';
 *   app.use(strictProxyGate);  // Before routes
 *   validateProxyGateConfig(); // After middleware setup
 * 
 * @module middleware/strictProxyGate
 * @author LinkSnap Team
 * @version 2.0.0
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import ipaddr from 'ipaddr.js';
import { isIPv4, isInternalClusterIP, isCloudflareEgressIP, formatPreferredIP } from '../utils/ipUtils.js';
import { safeCompare } from '../utils/cryptoUtils.js';

// ═══════════════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Parse comma-separated IPs from environment variable
 * @param {string} envValue - Comma-separated IP string
 * @returns {string[]} Array of trimmed IP addresses
 */
const parseTrustedIPs = (envValue) => {
    if (!envValue) return [];
    return envValue
        .split(',')
        .map(ip => ip.trim())
        .filter(ip => ip.length > 0);
};

// ═══════════════════════════════════════════════════════════════════════════════
// CONFIGURATION (Loaded from .env only - NO hardcoded values!)
// ═══════════════════════════════════════════════════════════════════════════════

const CONFIG = {
    // Master toggle - set to 'false' for local development
    enabled: process.env.PROXY_GATE_ENABLED === 'true',

    // Secret token (must match Azure Nginx config exactly)
    secret: process.env.PROXY_SECRET,

    // Trusted proxy IPs (supports legacy singular and new plural naming)
    // Example: "100.90.234.100" or "100.90.234.100,100.90.234.101"
    trustedProxyIPs: parseTrustedIPs(
        process.env.TRUSTED_PROXY_IPS || process.env.TRUSTED_PROXY_IP
    ),

    // Header name for real user IP (set by Cloudflare: cf-connecting-ip)
    realIpHeader: (process.env.REAL_IP_HEADER || 'cf-connecting-ip').toLowerCase(),

    // Header name for secret token (set by Azure Nginx)
    secretHeader: 'x-linksnap-proxy-secret',

    // Health check path that bypasses all authentication
    // Used by load balancers, monitoring services, and Nginx health checks
    healthCheckPath: '/health',
};

// ═══════════════════════════════════════════════════════════════════════════════
// IP EXTRACTION UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Extract the connecting IP address (could be Tailscale IP or direct connection)
 * Handles IPv6-mapped IPv4 addresses (::ffff:192.168.1.1 → 192.168.1.1)
 * 
 * IMPORTANT: Always uses socket.remoteAddress to get the DIRECT connection,
 * not req.ip which can be influenced by X-Forwarded-For headers.
 * 
 * @param {import('express').Request} req - Express request object
 * @returns {string} The connecting IP address
 */
const getConnectingIP = (req) => {
    // Use socket.remoteAddress directly (bypasses Express trust proxy logic)
    // This gives us the ACTUAL connecting IP (should be Cloudflare tunnel IP)
    let ip = req.socket?.remoteAddress ||
        req.connection?.remoteAddress ||
        'unknown';

    // Normalize IPv6-mapped IPv4 addresses
    // Example: ::ffff:192.168.1.1 → 192.168.1.1
    if (typeof ip === 'string' && ip.startsWith('::ffff:')) {
        ip = ip.substring(7);
    }

    return ip;
};

/**
 * Determine if the connecting IP originates from a trusted proxy/hop
 * (Cloudflare tunnel pods, Tailscale CGNAT, or internal K8s/localhost ranges).
 * 
 * @param {string} ip - The direct connecting IP
 * @returns {boolean} True if the hop is trusted and may set CF-Connecting-IP
 */
// ── Env-scoped trusted proxy CIDRs ──────────────────────────────────────
// By default the code below trusts broad K8s prefixes (10.42./10.244./10.0.).
// In a flat pod network ANY compromised pod could then spoof cf-connecting-ip
// and rotate victim IPs through rate limits / bans. Operators can now scope
// trust to the actual tunnel/pod CIDRs via:
//   REAL_IP_TRUSTED_CIDRS=10.42.0.0/16,10.244.0.0/16
// When set, these REPLACE the hardcoded prefixes (loopback/Tailscale/explicit
// TRUSTED_PROXY_IPS still always apply).
const envTrustedCIDRs = (process.env.REAL_IP_TRUSTED_CIDRS || '')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => {
        try {
            return ipaddr.parseCIDR(c);
        } catch {
            return null;
        }
    })
    .filter(Boolean);

const isEnvTrustedCIDR = (ip) => {
    if (envTrustedCIDRs.length === 0) return false;
    try {
        const parsed = ipaddr.parse(ip.replace(/^::ffff:/, ''));
        return envTrustedCIDRs.some(([range, bits]) => parsed.kind() === range.kind() && parsed.match([range, bits]));
    } catch {
        return false;
    }
};

const isDockerBridgeSubnet = (ip) => {
    if (!ip || typeof ip !== 'string') return false;
    const parts = ip.split('.');
    if (parts.length !== 4) return false;
    const first = parseInt(parts[0], 10);
    const second = parseInt(parts[1], 10);
    return first === 172 && second >= 16 && second <= 31;
};

const isAuthenticatedBFF = (req) => {
    const bffSecret = process.env.BFF_SECRET?.trim();
    if (!bffSecret) return false;
    return (
        req.headers?.['x-linksnap-bff'] === 'true' &&
        safeCompare(req.headers?.['x-linksnap-bff-secret'], bffSecret)
    );
};

const isTrustedProxyIP = (ip) => {
    if (!ip || typeof ip !== 'string') return false;

    if (envTrustedCIDRs.length > 0) {
        // Scoped mode: only loopback, Tailscale, explicit list and the configured CIDRs
        return isTailscaleSubnet(ip) ||
            isTrustedIP(ip) ||
            ip === '127.0.0.1' ||
            ip === '::1' ||
            ip === '::ffff:127.0.0.1' ||
            ip.startsWith('127.') ||
            isEnvTrustedCIDR(ip);
    }

    // Legacy broad defaults (K8s/Docker dev/legacy behaviour)
    return isTailscaleSubnet(ip) ||
        isTrustedIP(ip) ||
        ip === '127.0.0.1' ||
        ip === '::1' ||
        ip === '::ffff:127.0.0.1' ||
        ip.startsWith('127.') ||
        ip.startsWith('10.42.') ||
        ip.startsWith('10.244.') ||
        ip.startsWith('10.0.') ||
        isDockerBridgeSubnet(ip);
};

/**
 * Extract the REAL user's IP (trusted Cloudflare header only)
 * 
 * When traffic traverses our authenticated Cloudflare Pages BFF
 * (Browser -> CF Pages BFF -> CF Edge -> cloudflared -> Origin),
 * Cloudflare overwrites `cf-connecting-ip` on the BFF->origin hop with a
 * Cloudflare Worker egress IP, while our authenticated BFF preserves the
 * browser's authoritative IP in `cf-visitor-ip`.
 * 
 * Priority (only when direct socket is a trusted proxy hop):
 * 1. Authenticated Pages BFF (`X-LinkSnap-BFF-Secret` verified): `cf-visitor-ip` first
 * 2. Direct Cloudflare connecting IP: `cf-connecting-ip` (filtering CF egress CIDRs)
 * 3. Cloudflare Pseudo IPv4: `cf-pseudo-ipv4`
 * 4. Pages BFF visitor IP fallback: `cf-visitor-ip`
 * 5. Non-Cloudflare fallback (`x-real-ip` / leftmost `x-forwarded-for`)
 * 
 * @param {import('express').Request} req - Express request object
 * @returns {string} The real user's IP address
 */
export const getRealUserIP = (req) => {
    const connectingIP = getConnectingIP(req);
    const hopIsTrusted = isTrustedProxyIP(connectingIP);

    if (hopIsTrusted) {
        // Priority 0: Authenticated Pages BFF carries the true browser IP in cf-visitor-ip
        // because Cloudflare overwrites cf-connecting-ip with Worker egress on the BFF->origin hop.
        if (isAuthenticatedBFF(req)) {
            const bffVisitorIp = req.headers['cf-visitor-ip'];
            if (bffVisitorIp && typeof bffVisitorIp === 'string') {
                const formatted = formatPreferredIP(bffVisitorIp.trim());
                if (formatted && !isCloudflareEgressIP(formatted) && !isInternalClusterIP(formatted)) {
                    return formatted;
                }
            }
        }

        // Priority 1: Direct Cloudflare connecting IP (authoritative, stamped by Cloudflare edge — cannot be spoofed)
        const cfIp = req.headers['cf-connecting-ip'];
        if (cfIp && typeof cfIp === 'string') {
            const formatted = formatPreferredIP(cfIp.trim());
            if (formatted && !isCloudflareEgressIP(formatted) && !isInternalClusterIP(formatted)) {
                return formatted;
            }
        }

        // Priority 2: Cloudflare Pseudo IPv4 (fallback only when cf-connecting-ip is absent/egress)
        const pseudoIPv4 = req.headers['cf-pseudo-ipv4'];
        if (pseudoIPv4 && typeof pseudoIPv4 === 'string') {
            const formatted = formatPreferredIP(pseudoIPv4.trim());
            if (formatted && isIPv4(formatted) && !isCloudflareEgressIP(formatted) && !isInternalClusterIP(formatted)) {
                return formatted;
            }
        }

        // Priority 3: Pages BFF visitor IP (injected by our edge function)
        const visitorIp = req.headers['cf-visitor-ip'];
        if (visitorIp && typeof visitorIp === 'string') {
            const formatted = formatPreferredIP(visitorIp.trim());
            if (formatted && !isCloudflareEgressIP(formatted) && !isInternalClusterIP(formatted)) {
                return formatted;
            }
        }

        // Priority 4: Non-Cloudflare fallback only (e.g. plain Nginx proxy in private LAN/dev)
        // Strictly inspect only the leftmost (client) IP in X-Forwarded-For to prevent spoofing
        const fallbackCandidates = [];
        const addFallback = (val) => {
            if (!val || typeof val !== 'string') return;
            const firstVal = val.split(',')[0].trim();
            const formatted = formatPreferredIP(firstVal);
            if (formatted && !isCloudflareEgressIP(formatted) && !isInternalClusterIP(formatted)) {
                fallbackCandidates.push(formatted);
            }
        };

        addFallback(req.headers['x-real-ip']);
        addFallback(req.headers['x-forwarded-for']);

        if (fallbackCandidates.length > 0) {
            return fallbackCandidates[0];
        }

        // If cfIp was present but flagged as internal/egress, prefer it over internal K8s socket IP
        if (cfIp && typeof cfIp === 'string' && cfIp.trim()) {
            const formattedCfIp = formatPreferredIP(cfIp.trim());
            if (!isInternalClusterIP(formattedCfIp)) {
                return formattedCfIp;
            }
        }
    }

    // Direct connection fallback (local development or internal calls)
    const fallback = formatPreferredIP(connectingIP);
    if (fallback && !isInternalClusterIP(fallback)) {
        return fallback;
    }
    return '127.0.0.1';
};

// ═══════════════════════════════════════════════════════════════════════════════
// IP VALIDATION UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Check if IP is in Tailscale's CGNAT subnet (100.64.0.0/10)
 * Tailscale uses this range for all devices on the tailnet
 * 
 * Range: 100.64.0.0 - 100.127.255.255
 * 
 * @param {string} ip - IP address to check
 * @returns {boolean} True if IP is in Tailscale subnet
 */
const isTailscaleSubnet = (ip) => {
    if (!ip || typeof ip !== 'string') return false;

    const parts = ip.split('.');
    if (parts.length !== 4) return false;

    const firstOctet = parseInt(parts[0], 10);
    const secondOctet = parseInt(parts[1], 10);

    // Tailscale uses CGNAT range: 100.64.0.0/10
    // First octet must be 100
    // Second octet must be 64-127 (binary: 01xxxxxx)
    return firstOctet === 100 && secondOctet >= 64 && secondOctet <= 127;
};

/**
 * Check if IP is in the explicitly trusted list
 * 
 * @param {string} ip - IP address to check
 * @returns {boolean} True if IP is explicitly trusted
 */
const isTrustedIP = (ip) => {
    return CONFIG.trustedProxyIPs.includes(ip);
};

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN MIDDLEWARE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Strict Proxy Gate Middleware
 * 
 * Validates all incoming requests and ensures they come through authorized proxies.
 * Attaches the real user IP to req.realUserIP for downstream use.
 * 
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {import('express').NextFunction} next - Express next function
 */
export const strictProxyGate = (req, res, next) => {
    // ═══════════════════════════════════════════════════════════════════════════
    // UNIVERSAL REAL USER IP EXTRACTION
    // ═══════════════════════════════════════════════════════════════════════════
    // Extract real client IP using Cloudflare headers (CF-Connecting-IP / CF-Visitor-IP)
    const realIP = getRealUserIP(req);
    req.realUserIP = realIP;

    // Dynamically bind req.ip to ensure third-party middlewares, rate limiters,
    // and loggers automatically receive the real Cloudflare user IP
    try {
        Object.defineProperty(req, 'ip', {
            configurable: true,
            enumerable: true,
            get: () => req.realUserIP,
        });
    } catch {
        // Ignore if property is already non-configurable
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 0. STATIC ASSETS BYPASS
    // ═══════════════════════════════════════════════════════════════════════════
    // Allow static assets to be served without proxy authentication
    // These are public files that should be accessible directly
    const path = req.path || '';
    if (
        path.startsWith('/assets/') ||
        path === '/manifest.json' ||
        path === '/manifest.webmanifest' ||
        path === '/robots.txt' ||
        path === '/sitemap.xml' ||
        path === '/sw.js' ||
        path === '/favicon.ico' ||
        path === '/favicon.svg' ||
        path === '/favicon-16x16.png' ||
        path === '/favicon-32x32.png' ||
        path === '/apple-touch-icon.png'
    ) {
        return next();
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 0.5. PUBLIC API ENDPOINTS BYPASS
    // ═══════════════════════════════════════════════════════════════════════════
    // These API routes are public and should be accessible without proxy auth headers
    // They are still accessible through the proxy, just don't require the secret header
    const publicApiPaths = [
        '/api/health',           // Health check endpoints for K8s liveness/readiness/startup probes
        '/api/ready',            // K8s readiness probe
        '/api/changelog',        // Public changelog page
        '/api/roadmap',          // Public roadmap page
        '/api/feedback',         // Public feedback submission (POST)
        '/api/url/',             // URL redirect (GET /:shortId)
        '/api/auth/',            // Auth routes (login, register, etc.)
        '/api/users/public',     // Public profile data
        '/api/.d/',              // Hidden device auth routes (has its own ipWhitelist)
        '/api/analytics/track',  // Internal analytics from Nginx mirror (uses X-Internal-Analytics-Secret)
        '/api/webhooks',         // External webhooks (Razorpay/LemonSqueezy) - secure via signature verification
    ];

    const isPublicApi = publicApiPaths.some(apiPrefix => path.startsWith(apiPrefix));

    if (isPublicApi) {
        // Debug only — avoid log spam in production for every public request
        if (process.env.NODE_ENV !== 'production') {
            console.log(`[ProxyGate] ✅ Public API bypass for: ${path}`);
        }
        return next();
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 1. HEALTH CHECK BYPASS
    // ═══════════════════════════════════════════════════════════════════════════
    // Allow health checks without authentication for:
    // - Load balancer health probes
    // - External monitoring services (UptimeRobot, etc.)
    // - Nginx upstream health checks
    // Allow /ready to pass through to Express readiness handler (which checks MongoDB connectivity)
    if (path === '/ready' && (req.method === 'GET' || req.method === 'HEAD')) {
        return next();
    }

    if ((path === CONFIG.healthCheckPath || path === '/healthz') && (req.method === 'GET' || req.method === 'HEAD')) {
        return res.status(200).json({
            status: 'ok',
            timestamp: new Date().toISOString(),
            // Don't expose internal details in health check
        });
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 2. BYPASS CHECK - For Local Development
    // ═══════════════════════════════════════════════════════════════════════════
    // When PROXY_GATE_ENABLED=false, skip all security checks
    // Use this for local development where you're not behind a proxy
    if (!CONFIG.enabled) {
        // In dev mode / K8s mode without ProxyGate, extract real IP via headers (Cloudflare / Ingress)
        req.realUserIP = getRealUserIP(req);
        return next();
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 3. SECRET TOKEN VALIDATION
    // ═══════════════════════════════════════════════════════════════════════════
    const clientSecret = req.headers[CONFIG.secretHeader];

    // Use constant-time comparison to prevent timing oracle attacks (CWE-208)
    const secretMatches = safeCompare(clientSecret, CONFIG.secret);

    if (!secretMatches) {
        // Log for security monitoring (avoid logging the secret itself!)
        console.warn(`[ProxyGate] ❌ BLOCKED - Invalid/missing secret token`);
        console.warn(`[ProxyGate]    Connecting IP: ${getConnectingIP(req)}`);
        console.warn(`[ProxyGate]    Path: ${req.method} ${req.path}`);
        console.warn(`[ProxyGate]    Has Secret: ${!!clientSecret}`);

        // Return vague error - don't reveal security details to attackers
        return res.status(403).json({
            error: 'Access Denied',
            message: 'This endpoint is not publicly accessible.',
        });
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 4. IP WHITELIST VALIDATION (Defense in Depth)
    // ═══════════════════════════════════════════════════════════════════════════
    // Even with valid secret, verify the request comes from trusted network
    // This prevents secret token leakage from granting access
    const connectingIP = getConnectingIP(req);

    // Allow if EITHER:
    // - IP is in Tailscale subnet (100.64.0.0/10)
    // - IP is in explicit trusted list
    const isInTailscaleSubnet = isTailscaleSubnet(connectingIP);
    const isExplicitlyTrusted = isTrustedIP(connectingIP);

    if (!isInTailscaleSubnet && !isExplicitlyTrusted) {
        console.warn(`[ProxyGate] ❌ BLOCKED - Untrusted IP with valid secret`);
        console.warn(`[ProxyGate]    Connecting IP: ${connectingIP}`);
        // Redacted for security (CWE-312) - Log count instead of values
        console.warn(`[ProxyGate]    Trusted IPs Configured: ${CONFIG.trustedProxyIPs.length}`);
        console.warn(`[ProxyGate]    In Tailscale Subnet: ${isInTailscaleSubnet}`);

        return res.status(403).json({
            error: 'Access Denied',
            message: 'This endpoint is not publicly accessible.',
        });
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 5. EXTRACT REAL USER IP
    // ═══════════════════════════════════════════════════════════════════════════
    // Extract the actual user's IP from headers for:
    // - Rate limiting (so we limit real users, not the proxy)
    // - Ban system (so we ban real users, not the proxy)
    // - Analytics and logging
    req.realUserIP = getRealUserIP(req);

    // Debug log in non-production (remove or adjust for production)
    if (process.env.NODE_ENV !== 'production') {
        console.log(`[ProxyGate] ✓ Request via ${connectingIP} → Real User: ${req.realUserIP}`);
    }

    next();
};

// ═══════════════════════════════════════════════════════════════════════════════
// HELPER EXPORTS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Get the real user IP from request
 * 
 * Use this in rate limiters and ban systems instead of req.ip
 * This ensures you're limiting/banning the actual user, not the Azure proxy
 * 
 * @example
 * import { getUserIP } from './middleware/strictProxyGate.js';
 * 
 * // In rate limiter:
 * skip: (req) => isWhitelisted(getUserIP(req))
 * 
 * // In ban check:
 * const userIP = getUserIP(req);
 * const isBanned = await checkBan(userIP);
 * 
 * @param {import('express').Request} req - Express request object
 * @returns {string} The real user's IP address
 */
export const getUserIP = (req) => {
    // If proxy gate has processed the request, use the extracted real IP
    // Otherwise check CF-Connecting-IP header or fall back to Express's IP detection
    const raw = req.realUserIP || req.headers?.['cf-connecting-ip'] || req.ip || 'unknown';
    const formatted = formatPreferredIP(raw);
    if (formatted && !isInternalClusterIP(formatted)) {
        return formatted;
    }
    return '127.0.0.1';
};

export { formatPreferredIP };

// ═══════════════════════════════════════════════════════════════════════════════
// STARTUP VALIDATION
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Validate proxy gate configuration on server startup
 * 
 * Call this after setting up middleware to ensure all required
 * environment variables are properly configured.
 * 
 * Will exit the process with error if misconfigured in production.
 * 
 * @example
 * // In server/index.js, after middleware setup:
 * validateProxyGateConfig();
 */
export const validateProxyGateConfig = () => {
    console.log('\n[ProxyGate] ═══════════════════════════════════════════════════════');

    if (CONFIG.enabled) {
        const errors = [];
        const warnings = [];

        // Check required configuration
        if (!CONFIG.secret) {
            errors.push('PROXY_SECRET is required when PROXY_GATE_ENABLED=true');
        }

        if (CONFIG.trustedProxyIPs.length === 0) {
            errors.push('TRUSTED_PROXY_IPS (or TRUSTED_PROXY_IP) is required when PROXY_GATE_ENABLED=true');
        }

        // Validate secret strength
        if (CONFIG.secret && CONFIG.secret.length < 32) {
            errors.push('PROXY_SECRET must be at least 32 characters (recommend 64-char hex from: openssl rand -hex 32)');
        }

        // Check for common mistakes
        if (CONFIG.secret && CONFIG.secret.includes(' ')) {
            warnings.push('PROXY_SECRET contains spaces - this may cause header matching issues');
        }

        // Validate IP format (basic check)
        CONFIG.trustedProxyIPs.forEach((ip, index) => {
            if (!ip.match(/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/)) {
                // Redacted for security (CWE-312) - Log index instead of value
                warnings.push(`Trusted IP at index ${index} doesn't look like a valid IPv4 address`);
            }
        });

        // Exit on errors
        if (errors.length > 0) {
            console.error('[ProxyGate] ❌ CONFIGURATION ERRORS:');
            errors.forEach(e => console.error(`[ProxyGate]    • ${e}`));
            console.error('[ProxyGate] ═══════════════════════════════════════════════════════\n');
            process.exit(1);
        }

        // Show warnings
        if (warnings.length > 0) {
            console.warn('[ProxyGate] ⚠️  WARNINGS:');
            warnings.forEach(w => console.warn(`[ProxyGate]    • ${w}`));
        }

        // Success message
        console.log('[ProxyGate] ✓ Security middleware ENABLED');
        // Redacted for security (CWE-312) - Log count instead of values
        console.log(`[ProxyGate]   • Trusted Proxies: ${CONFIG.trustedProxyIPs.length} configured`);
        console.log(`[ProxyGate]   • Real IP Header: ${CONFIG.realIpHeader}`);
        console.log(`[ProxyGate]   • Health Check: GET ${CONFIG.healthCheckPath} (bypasses auth)`);
        // Redacted for security (CWE-312) - Do not log secret values or metadata derived from them
        console.log('[ProxyGate]   • Secret Token: Configured');

    } else {
        // Disabled mode
        console.warn('[ProxyGate] ⚠️  Security middleware DISABLED');
        console.warn('[ProxyGate]    Set PROXY_GATE_ENABLED=true for production');
        console.warn('[ProxyGate]    Current mode: Direct access allowed (development)');
    }

    console.log('[ProxyGate] ═══════════════════════════════════════════════════════\n');
};

// ═══════════════════════════════════════════════════════════════════════════════
// DEFAULT EXPORT (for flexibility)
// ═══════════════════════════════════════════════════════════════════════════════

export default strictProxyGate;
