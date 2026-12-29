// Load environment variables FIRST - must be before any other imports
import './config/env.js';

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';
import connectDB from './config/db.js';
import errorHandler from './middleware/errorHandler.js';
import mongoSanitize from './middleware/sanitizer.js';
import logger from './utils/logger.js';
import { apiLimiter } from './middleware/rateLimiter.js';
import frontendGate from './middleware/frontendGate.js';
import lusca from 'lusca';
import cookieSession from 'cookie-session';
import crypto from 'node:crypto';

import authRoutes from './routes/authRoutes.js';
import urlRoutes from './routes/urlRoutes.js';
import analyticsRoutes from './routes/analyticsRoutes.js';
// ═══════════════════════════════════════════════════════════════════════════════
// PROXY GATE SECURITY (Azure → AWS Migration)
// ═══════════════════════════════════════════════════════════════════════════════
// This middleware ensures ALL requests come through authorized Azure proxy
// Set PROXY_GATE_ENABLED=true in production, false for local development
import { strictProxyGate, validateProxyGateConfig } from './middleware/strictProxyGate.js';
import { restrictedZoneGate } from './middleware/restrictedZoneGate.js';
import { formHoneypotGate } from './middleware/formHoneypot.js';
// Conditional Admin Import
// Ghost Mode: Admin routes are ONLY loaded if explicitly enabled
let adminRoutes = null;
if (process.env.ADMIN_ENABLED === 'true') {
  adminRoutes = (await import('./routes/adminRoutes.js')).default;
}
import appealRoutes from './routes/appealRoutes.js';
import changelogRoutes from './routes/changelogRoutes.js';
import feedbackRoutes from './routes/feedbackRoutes.js';
import sessionRoutes from './routes/sessionRoutes.js';
import redirectRoutes from './routes/redirectRoutes.js';
import bioRoutes from './routes/bioRoutes.js';
import deviceAuthRoutes from './routes/deviceAuthRoutes.js';
import webhookRoutes from './routes/webhookRoutes.js';
import subscriptionRoutes from './routes/subscriptionRoutes.js';
import razorpayRoutes from './routes/razorpayRoutes.js';
import dbscRoutes from './routes/dbscRoutes.js';
import testerRoutes from './routes/testerRoutes.js';
// Conditional Dev Routes (strictly local development only)
let devRoutes = null;
if (process.env.NODE_ENV === 'development') {
  devRoutes = (await import('./routes/devRoutes.js')).default;
}
import { flushAndStop } from './services/clickStatsService.js';
import { stopDeviceAuthIntervals } from './controllers/deviceAuthController.js';
import { flushAnalyticsAndStop } from './services/analyticsService.js';
import { stopBanScheduler } from './services/banScheduler.js';
import { startCronJobs, stopCronJobs } from './services/cronService.js';
import compression from 'compression';
import mongoose from 'mongoose';
// Do NOT enable global mongoose.set('sanitizeFilter', true): it wraps trusted
// server-side operators ($ne, $exists, $gt, $in, $expr) in { $eq: ... } and
// breaks queries such as DBSC registration. Untrusted input is sanitized by mongoSanitize.
import { connectRedis, checkRedisConnection, disconnectRedis, isRedisConfigured } from './config/redis.js';
import { seedBloomFilters } from './services/bloomFilterService.js';

const app = express();
app.disable('x-powered-by');

// ═══════════════════════════════════════════════════════════════════════════════
// TRUST PROXY CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════
// When PROXY_GATE_ENABLED=true (production):
//   - Trust ONLY the Azure Tailscale IP from TRUSTED_PROXY_IPS
//   - This ensures we ONLY accept requests from the authorized proxy
//
// When PROXY_GATE_ENABLED=false (local dev):
//   - Trust 1 proxy in the chain (generic, for local testing)
//   - Security is disabled, so strictProxyGate will bypass validation
const getTrustProxySetting = () => {
  const isProxyGateEnabled = process.env.PROXY_GATE_ENABLED === 'true';

  if (isProxyGateEnabled) {
    // Production: Trust only the specific Azure Tailscale IPs
    const trustedIPs = process.env.TRUSTED_PROXY_IPS
      ? process.env.TRUSTED_PROXY_IPS.split(',').map(ip => ip.trim())
      : ['127.0.0.1', '10.42.0.0/16', '10.244.0.0/16', '10.0.0.0/8']; // Fallback to localhost + common K8s CNI/VPC subnets
    return trustedIPs;
  }

  // Local dev / K8s internal ingress: Trust RFC1918 private subnets + Tailscale CGNAT
  return ['loopback', 'linklocal', 'uniquelocal', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'];
};

app.set('trust proxy', getTrustProxySetting());

// Enable compression for all responses (Gzip/Brotli)
app.use(compression({
  level: 6, // Balance between speed and compression ratio
  threshold: 1024, // Only compress responses > 1KB
  filter: (req, res) => {
    if (req.headers['x-no-compression']) {
      return false;
    }
    return compression.filter(req, res);
  }
}));

// Middleware
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// ═══════════════════════════════════════════════════════════════════════════════
// STRICT PROXY GATE - FIRST SECURITY LAYER
// ═══════════════════════════════════════════════════════════════════════════════
// This MUST be the first middleware after basic setup (morgan/compression)
// Validates: Secret Token → Tailscale IP → Extracts Real User IP
// Bypasses: /health endpoint for load balancer probes
// Toggle: PROXY_GATE_ENABLED=false for local development
app.use(strictProxyGate);

// ═══════════════════════════════════════════════════════════════════════════════
// RESTRICTED ZONE GATE - SECOND SECURITY LAYER (IP JAIL)
// ═══════════════════════════════════════════════════════════════════════════════
// Intercepts traffic using the authoritative real user IP from Cloudflare.
// Quarantines abusive clients, drops hard-jailed IPs (HTTP 403), and throttles
// connections exhibiting rapid burst clicks or scraping anomalies.
app.use(restrictedZoneGate);

// Generate CSP Nonce (Lazy on-demand getter to avoid crypto.randomBytes overhead on pure JSON APIs)
app.use((req, res, next) => {
  Object.defineProperty(res.locals, 'nonce', {
    get() {
      if (!this._nonce) {
        this._nonce = crypto.randomBytes(16).toString('base64');
      }
      return this._nonce;
    },
    configurable: true,
    enumerable: true
  });
  next();
});

// Build dynamic connectSrc for CSP based on configured allowed origins
const dynamicConnectSrc = [
  "'self'",
  ...(process.env.NODE_ENV === 'production'
    ? (process.env.CLIENT_URL ? [process.env.CLIENT_URL] : ['https://lksnp.qzz.io'])
    : [process.env.CLIENT_URL || "http://localhost:3000"]),
  // Allow all entries from ALLOWED_ORIGINS as well
  ...(() => {
    if (!process.env.ALLOWED_ORIGINS) return [];
    return process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()).filter(Boolean);
  })(),
].filter(Boolean);

// Security headers with Helmet
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
      scriptSrc: [
        "'self'",
        (req, res) => `'nonce-${res.locals.nonce}'`,
        'https://challenges.cloudflare.com',
        'https://checkout.razorpay.com',
        'https://api.razorpay.com',
        'https://cdn.razorpay.com',
        'https://*.razorpay.com',
        'https://razorpay.com',
        'https://static.cloudflareinsights.com',
        'https://ajax.cloudflare.com',
      ],
      styleSrc: ["'self'", "'unsafe-inline'"], // Required for inline styles
      imgSrc: ["'self'", "data:", "https:"],
      mediaSrc: ["'self'", "data:"],
      connectSrc: new Set([
        ...dynamicConnectSrc,
        'https://challenges.cloudflare.com',
        'https://checkout.razorpay.com',
        'https://api.razorpay.com',
        'https://*.razorpay.com',
        'https://razorpay.com',
        'https://cloudflareinsights.com',
        'https://static.cloudflareinsights.com',
      ]),
      fontSrc: ["'self'", "https:", "data:"],
      frameSrc: ["'self'", 'https://challenges.cloudflare.com', 'https://checkout.razorpay.com', 'https://api.razorpay.com', 'https://*.razorpay.com', 'https://razorpay.com'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'", 'https://checkout.razorpay.com', 'https://api.razorpay.com', 'https://*.razorpay.com', 'https://razorpay.com'],
      frameAncestors: ["'none'"],
      workerSrc: ["'self'", "blob:"],
      manifestSrc: ["'self'"],
      upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  crossOriginResourcePolicy: { policy: 'same-site' },
  originAgentCluster: true,
  dnsPrefetchControl: { allow: true },
  hsts: {
    maxAge: 31536000, // 1 year
    includeSubDomains: true,
    preload: true,
  },
  frameguard: {
    action: 'deny',
  },
  referrerPolicy: {
    policy: 'strict-origin-when-cross-origin',
  },
}));

// Permissions-Policy header for API and server-rendered responses
app.use((req, res, next) => {
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), publickey-credentials-get=(self), payment=(self "https://checkout.razorpay.com" "https://api.razorpay.com" "https://razorpay.com"), clipboard-write=(self), clipboard-read=(self), fullscreen=(self)'
  );
  next();
});

const normalizeOrigin = (value) => String(value || '').trim().replace(/\/$/, '');

const parseCsvOrigins = (value) => {
  if (!value) return [];
  return value
    .split(',')
    .map((item) => normalizeOrigin(item))
    .filter(Boolean);
};

// Keep only canonical domains here. Add extras via ALLOWED_ORIGINS env var.
const productionDefaultOrigins = [
  'https://lksnp.qzz.io',
  'https://api.lksnp.qzz.io',    // API subdomain used in BFF / Cloudflare Tunnel architecture
  'https://link-snap.pages.dev',  // Cloudflare Pages default domain (project-specific URL)
];

// Built-in wildcard: allows any current or future subdomain of lksnp.qzz.io
// (e.g. api.lksnp.qzz.io, beta.lksnp.qzz.io) without any config changes.
const BUILTIN_WILDCARD_REGEX = /^https:\/\/([a-z0-9-]+\.)*lksnp\.qzz\.io$/i;

// Pre-compiled dynamic allowed domains regex (compiled once at startup)
const DYNAMIC_ALLOWED_DOMAINS_REGEX = (() => {
  if (!process.env.DYNAMIC_ALLOWED_DOMAINS_REGEX) return null;
  try {
    let regexStr = process.env.DYNAMIC_ALLOWED_DOMAINS_REGEX;
    if (!regexStr.startsWith('^')) regexStr = '^' + regexStr;
    if (!regexStr.endsWith('$')) regexStr = regexStr + '$';
    return new RegExp(regexStr, 'i');
  } catch (e) {
    console.error(`[CORS] Invalid DYNAMIC_ALLOWED_DOMAINS_REGEX: ${e.message}`);
    return null;
  }
})();

const allowedOrigins = Array.from(new Set([
  normalizeOrigin(process.env.CLIENT_URL),
  ...parseCsvOrigins(process.env.ALLOWED_ORIGINS),
  ...productionDefaultOrigins,
  // Only allow localhost in development mode to prevent cross-origin attacks in production
  ...(process.env.NODE_ENV !== 'production' ? [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ] : []),
].filter(Boolean)));

app.use(cors({
  origin: (origin, callback) => {
    // Non-CORS requests (direct browser navigation, curl, security scanners) do not send an Origin header.
    // Calling callback(null, false) passes the request through without injecting 'Access-Control-Allow-Origin: *'.
    if (!origin) return callback(null, false);

    const normalizedOrigin = normalizeOrigin(origin);

    // Exact-match allowlist (fastest path)
    if (allowedOrigins.includes(normalizedOrigin)) {
      return callback(null, true);
    }

    // ── Wildcard: any *.lksnp.qzz.io subdomain ────────────────────────────
    // Covers any current or future subdomain automatically
    if (BUILTIN_WILDCARD_REGEX.test(normalizedOrigin)) {
      return callback(null, true);
    }

    // ── Dynamic host checker (via pre-compiled regex) ──────────────────────
    if (DYNAMIC_ALLOWED_DOMAINS_REGEX && DYNAMIC_ALLOWED_DOMAINS_REGEX.test(normalizedOrigin)) {
      return callback(null, true);
    }

    // For development, allow localhost and LAN variants
    if (process.env.NODE_ENV === 'development' && (
      normalizedOrigin.includes('localhost') ||
      normalizedOrigin.includes('127.0.0.1') ||
      normalizedOrigin.match(/^http:\/\/(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.)/) // Local network IPs
    )) {
      return callback(null, true);
    }

    return callback(null, false);
  },
  credentials: true,
  maxAge: 86400, // 24 hours preflight cache
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  exposedHeaders: [
    'Content-Disposition',
    'Retry-After',
    'RateLimit-Limit',
    'RateLimit-Remaining',
    'RateLimit-Reset',
    'Sec-Session-Registration',
    'Secure-Session-Registration',
    'Sec-Session-Response',
    'Secure-Session-Response',
    'Sec-Session-Challenge',
    'Secure-Session-Challenge',
    'X-WebAuthn-RP-ID',
  ],
}));

// Use JSON parser with raw body capture for webhooks
// ── Webhook parser FIRST : LemonSqueezy subscription/order payloads can
// exceed the global 10kb cap below — a 413 before signature verification would
// permanently drop payment events. /api/webhooks gets a dedicated 100kb parser.
app.use('/api/webhooks', express.json({
  limit: '100kb',
  verify: (req, res, buf) => {
    req.rawBody = buf; // Required for HMAC webhook signature verification
  }
}));

// ── Changelog bulk import parser : multi-entry import files can exceed the
// global 10kb cap. Scoped 256kb limit; body still flows through the global
// mongoSanitize middleware ($-keys, dotted keys, __proto__ all stripped).
app.use('/api/changelog/admin/import', express.json({ limit: '256kb' }));

app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// ... imports

// CSRF Protection (using lusca as recommended by CodeQL)
// Lusca requires a session to store the CSRF secret.
// We use cookie-session to provide a client-side session.
// ─── Cross-Origin Cookie Mode ──────────────────────────────────────────────
// When frontend is hosted on a DIFFERENT domain (CF Pages, Vercel, external CDN),
// cookies MUST use SameSite=None + Secure to be sent in cross-origin requests.
// When frontend is on the SAME domain (or same site like beta.lksnp and api.lksnp), 
// SameSite=Lax (or Strict) is dramatically safer than None.
// Since beta.lksnp.qzz.io and api.lksnp.qzz.io are same-site (lksnp.qzz.io), Lax works flawlessly.
const isCrossOriginFrontend = process.env.CROSS_ORIGIN_FRONTEND === 'true';
const cookieSameSite = isCrossOriginFrontend ? 'lax' : 'strict'; // Hardened from 'none' -> 'lax'
const cookieSecure  = process.env.NODE_ENV === 'production' || isCrossOriginFrontend;

app.use(cookieSession({
  name: 'session',
  keys: [(() => {
    const secret = process.env.SESSION_SECRET;
    if (!secret && process.env.NODE_ENV === 'production') {
      console.error('[FATAL] SESSION_SECRET env var is not set in production. Refusing to start with an insecure session key.');
      process.exit(1);
    }
    return secret || 'dev-only-insecure-session-key';
  })()],
  maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days (aligned with XSRF-TOKEN cookie lifetime)
  secure: cookieSecure,
  httpOnly: true,
  sameSite: cookieSameSite,
}));

// Configure CSRF with double-submit cookie pattern
// Note: XSRF-TOKEN is intentionally httpOnly: false so SPA client JS (Axios) 
// can read it from document.cookie and include it in the X-XSRF-TOKEN header.
// All sensitive session/auth cookies (jwt, access_token, session) remain strictly HttpOnly.
//
// ── Method-aware CSRF guard ─────────────────────────────────────────────
// The previous lusca blacklist exempted ALL of /api/url/* which also covered
// cookie-authenticated state-changers (PUT/DELETE /api/url/:id). We narrow
// exemptions to a minimal path list for NON-safe methods only:
//   • /api/webhooks            → HMAC signature verification instead of CSRF
//   • /api/url/:id/verify-password → public pre-session password bootstrap
//   • /api/dbsc                → browser-native protocol (C++ network stack)
//   • /api/auth/{login,register,refresh,logout} → pre-session auth bootstrap;
//     logout must never be blocked so cookies always clear
// Everything else — including PUT/DELETE on links — now requires the header.
//
// IMPORTANT: safe methods (GET/HEAD/OPTIONS) MUST still pass through lusca.
// Lusca seeds the XSRF-TOKEN cookie on every request it processes (including
// GETs) and skips validation for safe verbs internally. Short-circuiting GETs
// here would leave fresh visitors without the cookie, breaking their first
// state-changing request with 403 "CSRF token missing".
const csrfMiddleware = lusca.csrf({
  cookie: {
    name: 'XSRF-TOKEN',
    options: {
      httpOnly: false,
      secure: cookieSecure,
      sameSite: cookieSameSite,
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days - persistent cookie so browser close doesn't delete it
    }
  },
  header: 'X-XSRF-TOKEN'
});

const CSRF_EXEMPT_PATHS = [
  /^\/api\/webhooks/,
  /^\/api\/dbsc/,
  /^\/api\/\.d\/(?:challenge|verify)(?:\/|$)/,
  /^\/api\/auth\/(?:login|register|refresh|logout|forgot-password|reset-password|verify-otp|resend-otp)(?:\/|$)/,
  /^\/api\/url\/[^/]+\/verify-password$/,
];

app.use((req, res, next) => {
  const isSafeMethod = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
  if (!isSafeMethod && CSRF_EXEMPT_PATHS.some((re) => re.test(req.path))) {
    // Re-seed XSRF-TOKEN cookie & attach req.csrfToken on /api/auth/refresh without blocking on missing CSRF header
    if (req.path === '/api/auth/refresh') {
      const originalMethod = req.method;
      req.method = 'GET';
      try {
        return csrfMiddleware(req, res, (err) => {
          req.method = originalMethod;
          next(err);
        });
      } catch (err) {
        req.method = originalMethod;
        return next(err);
      }
    }
    return next();
  }
  return csrfMiddleware(req, res, next);
});

// NoSQL injection protection
app.use(mongoSanitize);

// Health Check Endpoints
import { isConnected } from './config/db.js';

// Basic health check - Zero-I/O liveness probe with edge cache headers (absorbs multi-IP polling)
app.get(['/api/health', '/api/healthz', '/health', '/healthz'], (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=5, stale-while-revalidate=5');
  res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// In-memory coalesced deep health state (10s TTL + singleflight promise)
// Guarantees at most ONE live Redis TCP PING per 10 seconds per pod even under distributed multi-IP floods.
const DEEP_HEALTH_CACHE_TTL_MS = 10_000;
let cachedDeepHealth = null;
let cachedDeepHealthExpiresAt = 0;
let inflightDeepHealth = null;

const getCoalescedDeepHealth = async () => {
  const now = Date.now();
  if (cachedDeepHealth && now < cachedDeepHealthExpiresAt) {
    return cachedDeepHealth;
  }
  if (inflightDeepHealth) {
    return inflightDeepHealth;
  }

  inflightDeepHealth = (async () => {
    try {
      const dbConnected = isConnected();
      const redisConfigured = isRedisConfigured();
      const redisReachable = await checkRedisConnection();
      const redisStatus = !redisConfigured ? 'not_configured' : (redisReachable ? 'connected' : 'unreachable');

      // Service is healthy if DB is up. Redis degraded is non-fatal (falls back to in-memory).
      const allOk = dbConnected;
      const result = {
        statusCode: allOk ? 200 : 503,
        body: {
          status: allOk ? 'ok' : 'degraded',
          timestamp: new Date().toISOString(),
          uptime: process.uptime(),
          services: {
            database: dbConnected ? 'connected' : 'disconnected',
            redis: redisStatus,
          },
        },
      };
      cachedDeepHealth = result;
      cachedDeepHealthExpiresAt = Date.now() + DEEP_HEALTH_CACHE_TTL_MS;
      return result;
    } finally {
      inflightDeepHealth = null;
    }
  })();

  return inflightDeepHealth;
};

// Deep health check - verifies database and Redis connectivity (also serves K8s /ready readiness probe)
app.get(['/api/health/deep', '/api/ready', '/ready'], async (req, res) => {
  const { statusCode, body } = await getCoalescedDeepHealth();
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=5, stale-while-revalidate=5');
  res.status(statusCode).json({
    ...body,
    uptime: process.uptime(),
  });
});

// Universal cache protection for sensitive authenticated API endpoints
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');
  next();
});

// Frontend-Only Origin Enforcement Gate
app.use('/api', frontendGate);

// Zero-overhead Form Honeypot & Quick-Submit Speed Gate
app.use('/api', formHoneypotGate());

// Rate Limiting
app.use('/api', apiLimiter);
// app.use('/api/auth', authLimiter); // Moved to specific routes in authRoutes.js


// Routes (API routes first)
app.use('/api/auth', authRoutes);
app.use('/api/dbsc', dbscRoutes);
app.use('/api/url', urlRoutes);
app.use('/api/analytics', analyticsRoutes);

if (adminRoutes) {
  app.use('/api/admin', adminRoutes);
}

// Hidden device auth routes (stealth biometric auth)
// Using obscure path /.d/ to hide from discovery
app.use('/api/.d', deviceAuthRoutes);

app.use('/api/appeals', appealRoutes);
app.use('/api/changelog', changelogRoutes);
app.use('/api/feedback', feedbackRoutes);
app.use('/api/sessions', sessionRoutes);
app.use('/api/webhooks', webhookRoutes);
app.use('/api/subscription', subscriptionRoutes);
app.use('/api/razorpay', razorpayRoutes);
app.use('/api/bio', bioRoutes);
app.use('/api/tester', testerRoutes);

if (devRoutes) {
  app.use('/api/dev', devRoutes);
}

// Short URL redirect routes (This must be after all API routes)
app.use('/', redirectRoutes);


  // Return 204 No Content for missing root favicons/assets instead of API 404 JSON errors
  app.get(['/favicon.ico', '/favicon.svg', '/favicon-16x16.png', '/favicon-32x32.png', '/apple-touch-icon.png', '/apple-touch-icon-precomposed.png'], (req, res) => {
    res.status(204).end();
  });

  app.get('/', (req, res) => {
    res.send('Link Snap API is running...');
  });

  // Catch-all for 404s (Express 5 path-to-regexp compatible syntax)
  app.get('{*path}', (req, res) => {
    // Return proper 404 response for invalid short URLs
    res.status(404).json({
      message: 'Short link not found',
      shortId: req.path.slice(1), // Remove leading slash
      suggestion: 'This link may have expired or been deleted'
    });
  });

// Error Handler
app.use(errorHandler);

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    // Start listening on PORT immediately so K8s health probes (startupProbe / livenessProbe)
    // receive 200 OK on /api/health while DB and Redis connections initialize in parallel.
    const server = app.listen(PORT, () => {
      logger.info(`Server running in ${process.env.NODE_ENV} mode on port ${PORT}`);
    });

    // HTTP keep-alive & timeout alignment (cloudflared origin pool uses 90s keep-alive)
    server.keepAliveTimeout = 95000; // 95s > cloudflared 90s pool idle timeout
    server.headersTimeout = 96000;   // Must exceed keepAliveTimeout in Node.js
    server.requestTimeout = 30000;   // 30s max for full request lifecycle

    await connectDB();

    // Initialise Upstash Redis / Local Redis (non-blocking fallback gracefully if not configured)
    await connectRedis();

    // Start background cron workers (Safe Browsing retries, backlog sweeps, subscription lifecycle)
    startCronJobs();

    // Seed Bloom Filters in the background
    seedBloomFilters().catch(err => {
        logger.error(`[BloomFilter] Background seeding error: ${err.message}`);
    });

    // Normalize legacy ::1 and internal cluster IPs in DB in the background
    (async () => {
        try {
            const TrustedDevice = (await import('./models/TrustedDevice.js')).default;
            const Session = (await import('./models/Session.js')).default;
            await Promise.all([
                TrustedDevice.updateMany({ registeredIP: { $in: ['::1', '0:0:0:0:0:0:0:1'] } }, { $set: { registeredIP: '127.0.0.1' } }),
                TrustedDevice.updateMany({ lastAccessIP: { $in: ['::1', '0:0:0:0:0:0:0:1'] } }, { $set: { lastAccessIP: '127.0.0.1' } }),
                TrustedDevice.updateMany({ registeredIP: /^10\.(42|244)\./ }, { $set: { registeredIP: '127.0.0.1' } }),
                TrustedDevice.updateMany({ lastAccessIP: /^10\.(42|244)\./ }, { $set: { lastAccessIP: '127.0.0.1' } }),
                Session.updateMany({ ipAddress: { $in: ['::1', '0:0:0:0:0:0:0:1'] } }, { $set: { ipAddress: '127.0.0.1' } }),
                Session.updateMany({ ipAddress: /^10\.(42|244)\./ }, { $set: { ipAddress: '127.0.0.1' } }),
            ]);
        } catch (err) {
            logger.warn(`[IPNormalization] Legacy IP normalization warning: ${err.message}`);
        }
    })();

    // ═══════════════════════════════════════════════════════════════════════════
    // VALIDATE PROXY GATE CONFIGURATION
    // ═══════════════════════════════════════════════════════════════════════════
    // This validates the proxy security settings and will exit with error if
    // misconfigured in production. MUST be called after DB connects but before listen.
    validateProxyGateConfig();

    // ─── Graceful Shutdown Handler ──────────────────────────────────────────────
    // Kubernetes sends SIGTERM when scaling down or rolling updates.
    // We must stop accepting new connections, finish in-flight requests,
    // flush analytics, and close DB before the 30-second SIGKILL deadline.
    const shutdown = async (signal) => {
      logger.info(`Received ${signal}. Starting graceful shutdown...`);

      // 1. Stop accepting new HTTP connections
      server.close(async () => {
        try {
          logger.info('[Shutdown] HTTP server closed. Cleaning up...');

          // 2. Stop background timers
          stopDeviceAuthIntervals();
          stopBanScheduler();
          stopCronJobs();

          // 3. Flush buffered click counts to DB (prevent data loss)
          logger.info('[Shutdown] Flushing click stats buffer...');
          await flushAndStop();

          // 3b. Flush buffered analytics to DB (prevent data loss)
          logger.info('[Shutdown] Flushing analytics buffer...');
          await flushAnalyticsAndStop();

          // 4. Gracefully shutdown BullMQ & Redis
          const { webhookQueue, webhookWorker, queueRedisClient, workerRedisClient } = await import('./services/webhookQueueService.js');
          logger.info('[Shutdown] Closing BullMQ workers and queues...');
          await webhookWorker.close();
          await webhookQueue.close();
          // Also disconnect the dedicated BullMQ IORedis clients (separate from app Redis)
          queueRedisClient.disconnect();
          workerRedisClient.disconnect();
          await disconnectRedis();

          // 5. Close MongoDB connection cleanly
          await mongoose.connection.close(false);
          logger.info('[Shutdown] MongoDB connection closed.');

          process.exit(0);
        } catch (err) {
          logger.error(`[Shutdown] Error during cleanup: ${err.message}`);
          process.exit(1);
        }
      });

      // Hard kill if graceful shutdown takes too long (K8s will SIGKILL at 30s anyway)
      setTimeout(() => {
        logger.error('[Shutdown] Timed out after 15s. Forcing exit.');
        process.exit(1);
      }, 15000);
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

  } catch (error) {
    logger.error(`Failed to start server: ${error.message}`);
    process.exit(1);
  }
};

startServer();

// ─── Global Error Safety Net ────────────────────────────────────────────────
// Prevents CrashLoopBackOff from unhandled async failures
process.on('unhandledRejection', (reason) => {
  logger.error(`[UnhandledRejection] ${reason}`);
  // Do NOT exit — log and let monitoring catch it
});

process.on('uncaughtException', (err) => {
  logger.error(`[UncaughtException] ${err.message}`);
  // Uncaught exceptions leave the process in an unknown state
  // Let it crash naturally so K8s restarts it
  process.exit(1);
});
