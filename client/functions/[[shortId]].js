// CF Pages Catch-all Edge Router for Short Links
// Intercepts requests not matched by api/[[path]].js or excluded in _routes.json.
// Canonical SPA routes short-circuit to env.ASSETS without hitting the origin;
// remaining GET/HEAD short-link candidates proxy to the backend with CF Access tokens.

const CANONICAL_SPA_ROUTES = new Set([
  'login',
  'register',
  'verify-email',
  'verify-otp',
  'forgot-password',
  'reset-password',
  'account-suspended',
  'pricing',
  'redeem',
  'terms',
  'privacy',
  'cookies',
  'changelog',
  'roadmap',
  'easter',
  'dev',
  '404',
  'teapot',
  'u',
  'dashboard',
  'admin',
  'admin-console',
]);

// Explicit static asset extension allowlist (avoids breaking dotted SPA params like /u/john.doe)
const STATIC_FILE_EXT_RE =
  /\.(?:js|mjs|cjs|css|map|ico|png|jpe?g|gif|svg|webp|avif|woff2?|ttf|eot|otf|json|webmanifest|xml|txt|html|wasm|br|gz)$/i;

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

const isNullBodyStatus = (status) => status === 204 || status === 205 || status === 304;

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  // Helper to serve assets from env.ASSETS while stripping lax CORS headers
  const serveCleanAsset = async (req, { isSpaHtml = false } = {}) => {
    const assetRes = await env.ASSETS.fetch(req);
    const assetHeaders = new Headers(assetRes.headers);
    assetHeaders.delete('access-control-allow-origin');
    assetHeaders.delete('access-control-allow-credentials');
    if (isSpaHtml) {
      assetHeaders.set('cache-control', 'no-cache, must-revalidate');
    }
    const hasNoBody = isNullBodyStatus(assetRes.status);
    if (hasNoBody && assetRes.body) {
      context.waitUntil(assetRes.body.cancel().catch(() => {}));
    }
    return new Response(hasNoBody ? null : assetRes.body, {
      status: assetRes.status,
      statusText: assetRes.statusText,
      headers: assetHeaders,
    });
  };

  const serveSpaIndex = () => {
    const indexRequest = new Request(new URL('/', request.url), {
      method: 'GET',
      headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    });
    return serveCleanAsset(indexRequest, { isSpaHtml: true });
  };

  // 1. Exact first-segment canonical SPA fast-path:
  // Never hijacks short links sharing a prefix (e.g. /login-party, /u-turn) and never
  // triggers unnecessary origin round-trips for SPA navigations.
  const firstSegment = url.pathname.split('/').filter(Boolean)[0]?.toLowerCase() || '';
  if (url.pathname === '/' || url.pathname === '/index.html' || CANONICAL_SPA_ROUTES.has(firstSegment)) {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return serveCleanAsset(request, { isSpaHtml: true });
    }
    return serveSpaIndex();
  }

  // 2. Static asset and root files guard:
  // Serve assets directly from env.ASSETS using an explicit extension allowlist.
  const isStaticFile =
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/workbox-') ||
    url.pathname === '/sw.js' ||
    STATIC_FILE_EXT_RE.test(url.pathname);

  if (isStaticFile) {
    const assetRes = await serveCleanAsset(request);
    if (assetRes.status !== 404) {
      return assetRes;
    }
    if (assetRes.body) {
      context.waitUntil(assetRes.body.cancel().catch(() => {}));
    }
    return new Response('Asset not found', {
      status: 404,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  }

  // 3. Short-link resolution only supports safe read methods (GET / HEAD)
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: {
        'content-type': 'application/json',
        allow: 'GET, HEAD',
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  }

  const apiBase = env.API_BASE_URL || 'https://api.lksnp.qzz.io';
  const targetUrl = `${apiBase}${url.pathname}${url.search}`;

  const headers = new Headers(request.headers);
  // Security: Strip all client-supplied internal secrets, BFF markers, and CF Access headers
  for (const h of SPOOFABLE_INTERNAL_HEADERS) {
    headers.delete(h);
  }
  for (const h of HOP_BY_HOP_HEADERS) {
    headers.delete(h);
  }

  // Inject Cloudflare Access Service Tokens so CF Access authorizes the request
  if (env.CF_CLIENT_ID && env.CF_CLIENT_SECRET) {
    headers.set('CF-Access-Client-Id', env.CF_CLIENT_ID);
    headers.set('CF-Access-Client-Secret', env.CF_CLIENT_SECRET);
  }
  headers.set('X-LinkSnap-BFF', 'true');
  if (env.BFF_SECRET) {
    headers.set('X-LinkSnap-BFF-Secret', env.BFF_SECRET);
  }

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

  // Forward Cloudflare GeoIP metadata and Ray ID for request tracing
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

  const upstreamRequest = new Request(targetUrl, {
    method: request.method,
    headers,
    redirect: 'manual', // IMPORTANT: Do NOT follow redirects; pass 301/302 back to browser
  });

  // Explicit upstream timeout (12s before SPA fallback)
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);

  try {
    const response = await fetch(upstreamRequest, { signal: controller.signal });

    // Fall back to the React SPA on 404 (unmatched short link / SPA route) OR 5xx/530
    // (tunnel/origin unavailable) so the offline-capable PWA shell still loads.
    if (response.status === 404 || response.status >= 500) {
      if (response.body) {
        context.waitUntil(response.body.cancel().catch(() => {}));
      }
      return serveSpaIndex();
    }

    // Otherwise, return the backend's response (301, 302, 200 preview HTML, etc.)
    const responseHeaders = new Headers(response.headers);
    const incomingOrigin = request.headers.get('origin');
    const acao = responseHeaders.get('access-control-allow-origin');
    if (acao === '*' || !incomingOrigin) {
      responseHeaders.delete('access-control-allow-origin');
      responseHeaders.delete('access-control-allow-credentials');
    }

    // Preserve multiple Set-Cookie headers (Fetch Headers constructor folds them by default)
    if (typeof response.headers.getSetCookie === 'function') {
      const cookies = response.headers.getSetCookie();
      if (cookies && cookies.length > 0) {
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
    return new Response(hasNoBody ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  } catch (err) {
    console.error('[Edge Router] Upstream fetch failed:', err.message);
    return serveSpaIndex();
  } finally {
    clearTimeout(timeoutId);
  }
}
