// CF Pages /api/* BFF Proxy Function
// This is a Cloudflare Pages Function that proxies all /api/* requests
// to the private backend API, injecting Cloudflare Access Service Tokens
// so the backend is never directly reachable by the public internet.
//
// Architecture:
//   Browser → CF Pages (yourdomain.com)
//     → /api/* → this function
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

const JSON_ERROR_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

const isNullBodyStatus = (status) => status === 204 || status === 205 || status === 304;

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
  const targetUrl = `${apiBase}${url.pathname}${url.search}`;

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

  // Forward Cloudflare GeoIP metadata and Ray ID for request tracing
  const cf = request.cf || {};
  if (cf.city) headers.set('cf-ipcity', cf.city);
  if (cf.country) headers.set('cf-ipcountry', cf.country);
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
