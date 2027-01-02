// CF Pages /api/* BFF Proxy Function
// This is a Cloudflare Pages Function that proxies all /api/* requests
// to the private backend API, injecting Cloudflare Access Service Tokens
// so the backend is never directly reachable by the public internet.
//
// Architecture:
//   Browser → CF Pages (yourdomain.com)
//     → /api/* → this function
//       → optional CF Cache API lookup for strictly public, unauthenticated GET allowlist
//       → strips spoofable client headers & injects CF Access Service Token + BFF secret
//         → api.lksnp.qzz.io (protected by CF Access — only accepts Service Tokens)
//           → Cloudflare Tunnel → K8s backend service
//
// Environment variables to set in CF Pages dashboard (Settings → Environment variables):
//   CF_CLIENT_ID      = your CF Access Service Token Client ID
//   CF_CLIENT_SECRET  = your CF Access Service Token Client Secret
//   BFF_SECRET        = shared BFF secret matching K8s linksnap-secrets
//   API_BASE_URL      = https://api.lksnp.qzz.io  (your tunnel-connected API origin)

const HOP_BY_HOP_HEADERS = [
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

const SPOOFABLE_INTERNAL_HEADERS = [
  'cf-access-client-id',
  'cf-access-client-secret',
  'cf-access-jwt-assertion',
  'x-linksnap-proxy-secret',
  'x-internal-analytics-secret',
  'x-linksnap-bff',
  'x-linksnap-bff-secret',
  'x-linksnap-client',
];

// Strictly public, non-personalized GET endpoints eligible for Cloudflare Cache API.
// NEVER add auth, dbsc, url, analytics, admin, or webhook routes here.
const EDGE_CACHEABLE_GET_PATHS = new Set([
  '/api/health',
  '/api/healthz',
  '/api/changelog/version',
  '/api/changelog',
  '/api/changelog/roadmap',
  '/api/subscription/pricing',
]);

// Public Link-in-Bio profiles (`/api/bio/:username`) — strictly excludes `/api/bio/me`.
const PUBLIC_BIO_PATH_RE = /^\/api\/bio\/([a-zA-Z0-9_-]{3,30})$/;

const isPublicBioPath = (normalizedPath) => {
  const match = PUBLIC_BIO_PATH_RE.exec(normalizedPath);
  if (!match) return false;
  const segment = match[1].toLowerCase();
  return segment !== 'me' && segment !== 'toggle';
};

const isEdgeCacheableGetPath = (normalizedPath) =>
  EDGE_CACHEABLE_GET_PATHS.has(normalizedPath) || isPublicBioPath(normalizedPath);

// Internal deep health endpoints are gated at the public BFF when HEALTH_CHECK_SECRET is configured
const GATED_DEEP_HEALTH_PATHS = new Set(['/api/health/deep', '/api/ready']);

// Public endpoints that return per-user fields (e.g. hasVoted) or should bypass edge cache
// for signed-in owners previewing immediate edits (public bio).
const PERSONALIZED_IF_AUTH_COOKIE_PATHS = new Set(['/api/changelog/roadmap']);

// Only allowlisted pagination query params are preserved in synthetic cache keys.
const SAFE_CACHE_QUERY_PARAMS = ['page', 'limit', 'skip'];

const AUTH_COOKIE_RE = /(?:^|;\s*)(?:access_token|jwt)=/;

const JSON_ERROR_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

const isNullBodyStatus = (status) => status === 204 || status === 205 || status === 304;

const normalizePath = (pathname) => (pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname);

const buildEdgeCacheKey = (reqUrl, normalizedPath) => {
  const cachePath = isPublicBioPath(normalizedPath) ? normalizedPath.toLowerCase() : normalizedPath;
  const canonical = new URL(cachePath, reqUrl.origin);
  for (const key of SAFE_CACHE_QUERY_PARAMS) {
    const val = reqUrl.searchParams.get(key);
    if (val !== null && val !== '') {
      canonical.searchParams.set(key, val);
    }
  }
  return new Request(canonical.toString(), { method: 'GET' });
};

export async function onRequest(context) {
  const { request, env } = context;

  // Validate required environment variables
  if (!env.CF_CLIENT_ID || !env.CF_CLIENT_SECRET) {
    console.error('[BFF] Missing CF_CLIENT_ID or CF_CLIENT_SECRET env vars');
    return new Response(JSON.stringify({ error: 'Proxy misconfiguration' }), {
      status: 500,
      headers: JSON_ERROR_HEADERS,
    });
  }

  const apiBase = env.API_BASE_URL || 'https://api.lksnp.qzz.io';

  // Preserve the /api pathname and query string when forwarding to backend
  const url = new URL(request.url);
  const normalizedPath = normalizePath(url.pathname);

  // Protect deep health/readiness probes from unauthenticated public internet flooding when configured
  if (GATED_DEEP_HEALTH_PATHS.has(normalizedPath) && env.HEALTH_CHECK_SECRET) {
    const providedKey = request.headers.get('x-health-key') || '';
    if (providedKey !== env.HEALTH_CHECK_SECRET) {
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: JSON_ERROR_HEADERS,
      });
    }
  }

  const targetUrl = `${apiBase}${url.pathname}${url.search}`;

  // Safe edge caching via Cloudflare Cache API for strictly public GET allowlist
  const edgeCache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const hasAuthHeader = Boolean(request.headers.get('authorization'));
  const hasAuthCookie = AUTH_COOKIE_RE.test(request.headers.get('cookie') || '');
  const bypassForAuthCookie =
    hasAuthCookie &&
    (PERSONALIZED_IF_AUTH_COOKIE_PATHS.has(normalizedPath) || isPublicBioPath(normalizedPath));
  const isCacheEligibleRequest =
    request.method === 'GET' &&
    isEdgeCacheableGetPath(normalizedPath) &&
    !hasAuthHeader &&
    !bypassForAuthCookie;

  let cacheKey = null;
  if (edgeCache && isCacheEligibleRequest) {
    cacheKey = buildEdgeCacheKey(url, normalizedPath);
    try {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        hitHeaders.set('X-Edge-Cache', 'HIT');
        return new Response(cached.body, {
          status: cached.status,
          statusText: cached.statusText,
          headers: hitHeaders,
        });
      }
    } catch (cacheErr) {
      console.warn('[BFF] Edge cache lookup failed:', cacheErr.message);
    }
  }

  // Clone headers, strip spoofable internal & hop-by-hop headers, then inject secrets
  const headers = new Headers(request.headers);
  for (const h of SPOOFABLE_INTERNAL_HEADERS) {
    headers.delete(h);
  }
  for (const h of HOP_BY_HOP_HEADERS) {
    headers.delete(h);
  }

  headers.set('CF-Access-Client-Id', env.CF_CLIENT_ID);
  headers.set('CF-Access-Client-Secret', env.CF_CLIENT_SECRET);
  headers.set('X-LinkSnap-BFF', 'true');
  if (env.BFF_SECRET) {
    headers.set('X-LinkSnap-BFF-Secret', env.BFF_SECRET);
  }
  headers.set('X-LinkSnap-Client', 'web-app');

  // Extract and preserve real client IP from incoming Cloudflare request
  const rawClientIP = request.headers.get('cf-connecting-ip');
  const pseudoIPv4 = request.headers.get('cf-pseudo-ipv4');
  const clientIP = rawClientIP === '::1' || rawClientIP === '0:0:0:0:0:0:0:1' ? '127.0.0.1' : rawClientIP;
  if (clientIP) {
    headers.set('cf-connecting-ip', clientIP);
    headers.set('cf-visitor-ip', clientIP);
    headers.set('x-real-ip', clientIP);
    headers.set('x-forwarded-for', clientIP);
  }
  if (pseudoIPv4) {
    headers.set('cf-pseudo-ipv4', pseudoIPv4);
  }

  // Forward Cloudflare GeoIP metadata, HTTP protocol, and Ray ID for request tracing & analytics
  const cf = request.cf || {};
  if (cf.city) headers.set('cf-ipcity', cf.city);
  if (cf.country) headers.set('cf-ipcountry', cf.country);
  if (cf.region) headers.set('cf-region', cf.region);
  if (cf.continent) headers.set('cf-ipcontinent', cf.continent);
  if (cf.timezone) headers.set('cf-timezone', cf.timezone);
  if (cf.httpProtocol) headers.set('cf-http-protocol', cf.httpProtocol);
  const cfRay = request.headers.get('cf-ray');
  if (cfRay) headers.set('cf-ray', cfRay);

  // Forward original public host and protocol to backend
  headers.set('x-forwarded-host', url.host);
  headers.set('x-forwarded-proto', url.protocol.replace(':', ''));

  // Forward the request to the backend; never follow redirects server-side so
  // BFF/CF Access credentials can never be forwarded to an external redirect target.
  const upstreamRequest = new Request(targetUrl, {
    method: request.method,
    headers,
    body: request.method !== 'GET' && request.method !== 'HEAD' ? request.body : undefined,
    redirect: 'manual',
  });

  // Explicit upstream timeout (30s)
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);

  try {
    const response = await fetch(upstreamRequest, { signal: controller.signal });

    // Strip lax/wildcard CORS headers
    const responseHeaders = new Headers(response.headers);
    const incomingOrigin = request.headers.get('origin');
    const acao = responseHeaders.get('access-control-allow-origin');
    if (acao === '*' || !incomingOrigin) {
      responseHeaders.delete('access-control-allow-origin');
      responseHeaders.delete('access-control-allow-credentials');
    }

    // Preserve multiple Set-Cookie headers (Fetch Headers constructor folds them by default)
    let hasSetCookie = responseHeaders.has('set-cookie');
    if (typeof response.headers.getSetCookie === 'function') {
      const cookies = response.headers.getSetCookie();
      if (cookies && cookies.length > 0) {
        hasSetCookie = true;
        responseHeaders.delete('set-cookie');
        for (const cookie of cookies) {
          responseHeaders.append('set-cookie', cookie);
        }
      }
    }

    const hasNoBody = isNullBodyStatus(response.status);
    if (hasNoBody && response.body) {
      context.waitUntil(response.body.cancel().catch(() => {}));
    }

    // Determine whether this response is strictly safe to store in Cloudflare Cache API
    const cacheControl = (responseHeaders.get('cache-control') || '').toLowerCase();
    const isCacheableResponse =
      Boolean(edgeCache && cacheKey) &&
      isCacheEligibleRequest &&
      response.status === 200 &&
      !hasNoBody &&
      !hasSetCookie &&
      !cacheControl.includes('private') &&
      !cacheControl.includes('no-store');

    if (isCacheableResponse) {
      responseHeaders.set('X-Edge-Cache', 'MISS');
    } else if (isCacheEligibleRequest) {
      responseHeaders.set('X-Edge-Cache', 'BYPASS');
    } else if (bypassForAuthCookie && isPublicBioPath(normalizedPath)) {
      // Signed-in owner previewing a bio page: never cache in browser or shared proxies
      responseHeaders.set('Cache-Control', 'private, no-cache, must-revalidate');
      responseHeaders.set('X-Edge-Cache', 'BYPASS');
    }

    const clientResponse = new Response(hasNoBody ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });

    if (isCacheableResponse) {
      const cloned = clientResponse.clone();
      const cacheHeaders = new Headers(cloned.headers);
      // Remove origin legacy/anti-proxy headers (set globally before route-level Cache-Control)
      // so Cloudflare Cache API honors the endpoint's public Cache-Control max-age cleanly.
      cacheHeaders.delete('set-cookie');
      cacheHeaders.delete('pragma');
      cacheHeaders.delete('expires');
      cacheHeaders.delete('surrogate-control');
      cacheHeaders.delete('x-edge-cache');
      if (!/(?:max-age|s-maxage)=\d+/.test(cacheControl)) {
        cacheHeaders.set('Cache-Control', 'public, max-age=60, s-maxage=60');
      }
      const cacheableResponse = new Response(cloned.body, {
        status: cloned.status,
        statusText: cloned.statusText,
        headers: cacheHeaders,
      });
      context.waitUntil(
        edgeCache
          .put(cacheKey, cacheableResponse)
          .catch((cacheErr) => console.warn('[BFF] Edge cache put failed:', cacheErr.message))
      );
    }

    return clientResponse;
  } catch (err) {
    if (controller.signal.aborted) {
      console.error('[BFF] Upstream fetch timed out after 30s');
      return new Response(JSON.stringify({ error: 'Gateway timeout' }), {
        status: 504,
        headers: JSON_ERROR_HEADERS,
      });
    }
    console.error('[BFF] Upstream fetch failed:', err.message);
    return new Response(JSON.stringify({ error: 'Backend unreachable' }), {
      status: 502,
      headers: JSON_ERROR_HEADERS,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}
