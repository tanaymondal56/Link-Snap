import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import checker from 'vite-plugin-checker'
import { VitePWA } from 'vite-plugin-pwa'
import viteCompression from 'vite-plugin-compression'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const clientPkg = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'))

// ── guard against unreplaced %VITE_*% literals in index.html ────────────
// Vite only substitutes %ENV% when the variable is defined; otherwise the raw
// literal ships to production (broken canonical/og/twitter URLs). This plugin
// substitutes safe fallbacks for anything left behind.
// Note: config files execute in Node — access env via globalThis so the
// browser-scoped ESLint no-undef rule doesn't fire on bare `process`.
const getNodeEnv = () => globalThis.process?.env ?? {};
const htmlEnvFallback = () => ({
  name: 'html-env-fallback',
  transformIndexHtml(html) {
    const env = getNodeEnv();
    const base = env.VITE_BASE_URL || 'https://lksnp.qzz.io';
    const domain = env.VITE_DOMAIN || 'lksnp.qzz.io';
    return html
      .split('%VITE_BASE_URL%').join(base)
      .split('%VITE_DOMAIN%').join(domain);
  },
});

// Cloudflare Rocket Loader strips/rewrites <script type="module"> tags unless data-cfasync="false"
// is explicitly preserved on the final transformed output.
const preserveCfAsync = () => ({
  name: 'preserve-cfasync',
  enforce: 'post',
  transformIndexHtml(html) {
    return html.replace(/<script\s+type="module"/g, '<script data-cfasync="false" type="module"');
  },
});

// Emit lightweight static build-meta.json (~80 bytes) served directly from Cloudflare Pages edge
// so open clients detect fresh deployments immediately without hitting the origin API.
const emitBuildMeta = (buildId, version, builtAt) => ({
  name: 'emit-build-meta',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'build-meta.json',
      source: JSON.stringify({
        buildId,
        version,
        builtAt,
      }),
    });
  },
});

// https://vite.dev/config/
export default defineConfig(async ({ mode }) => {
  // Dev-only plugins loaded conditionally
  const isDev = mode !== 'production'
  const appBuiltAt = new Date().toISOString()
  const appBuildId = isDev
    ? 'dev'
    : `${clientPkg.version}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`

  // Load dev plugins only in development
  const devPlugins = isDev ? [
    checker({
      enableBuild: false,
      eslint: {
        lintCommand: 'eslint "./src/**/*.{js,jsx}"',
        dev: {
          debounceMs: 300,
        },
      },
      overlay: {
        initialIsOpen: 'error',
        badge: true,
        devtools: 'auto',
      },
    }),
  ] : []

  return {
    define: {
      __APP_BUILD_ID__: JSON.stringify(appBuildId),
      __APP_BUILT_AT__: JSON.stringify(appBuiltAt),
    },
    resolve: {
      alias: mode !== 'development' ? [
        {
          find: './components/DevCommandCenter',
          replacement: path.resolve(__dirname, 'src/components/dev/DevStub.jsx'),
        },
        {
          find: '@/components/DevCommandCenter',
          replacement: path.resolve(__dirname, 'src/components/dev/DevStub.jsx'),
        },
        {
          find: /components[/\\]DevCommandCenter(?:\.jsx)?$/,
          replacement: path.resolve(__dirname, 'src/components/dev/DevStub.jsx'),
        },
      ] : [],
    },
    plugins: [
      htmlEnvFallback(),
      preserveCfAsync(),
      emitBuildMeta(appBuildId, clientPkg.version, appBuiltAt),
      tailwindcss(),
      react({
        // React Compiler (stable, React 19): auto-memoization at build time —
        // removes manual useMemo/useCallback debt and improves INP on
        // data-heavy views (virtualized dashboard, admin tables).
        babel: {
          plugins: [['babel-plugin-react-compiler', { target: '19' }]],
        },
      }),
      ...devPlugins, // Click-to-code inspector + debug toolbar (dev only)
      // Gzip pre-compression for K8s Nginx fallback (gzip_static on)
      viteCompression({
        algorithm: 'gzip',
        ext: '.gz',
        threshold: 10240, // Only compress files > 10KB
        deleteOriginFile: false, // Keep original files
      }), VitePWA({
        // autoUpdate + skipWaiting:true ensures new SWs activate immediately inside install,
        // preventing iOS Safari standalone PWAs from ever getting wedged in registration.waiting.
        // Our custom onNeedReload handler in pwa.js surfaces the update prompt once per activated update.
        registerType: 'autoUpdate',
        // Use the hook/manual registration path only; avoid injected scripts that can trip CSP
        injectRegister: false,
        workbox: {
          // Inline workbox runtime directly into sw.js so sw.js is self-contained without importScripts
          inlineWorkboxRuntime: true,
          // Workbox 7 / vite-plugin-pwa 2.0.0 safeguard against asset size error
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
          // Include index.html - required for navigateFallback to work
          globPatterns: ['**/*.{js,css,ico,png,svg,webp,html}'],
          // Exclude heavy/admin/SEO-only assets from initial SW precache so install & iOS updates stay fast;
          // lazy JS chunks are still runtime-cached on demand by the /assets/* CacheFirst rule below.
          globIgnores: [
            '**/build-meta.json',
            '**/assets/404.html',
            '**/50x.html',
            '**/og-image.*',
            '**/vite.svg',
            '**/offline.html',
            '**/offline.js',
            '**/assets/Admin*-*.js',
            '**/assets/admin-components-*.js',
            '**/assets/DeviceManagement-*.js',
            '**/assets/ChangelogManager-*.js',
            '**/assets/BetaPwaDiagnosticsPanel-*.js',
            '**/assets/chart-vendor-*.js',
            '**/assets/EasterEgg*-*.js',
          ],
          // Disable CacheFirst directoryIndex & navigateFallback so BOTH `/` and SPA subroutes
          // go through NetworkFirst below (fresh index.html when online, instant precache fallback offline).
          directoryIndex: null,
          navigateFallback: null,
          // Enable Navigation Preload so cold PWA launches fetch index.html in parallel with SW boot
          navigationPreload: true,
          // skipWaiting:true + clientsClaim:true activates new SWs immediately without getting stuck
          // in waiting state on iOS Safari standalone PWAs
          skipWaiting: true,
          clientsClaim: true,
          // Force SW update when any precached file changes
          cleanupOutdatedCaches: true,
          // Runtime caching for SPA navigation, versioned assets, and offline resilience
          runtimeCaching: [
            {
              // Strictly public, non-personalized read-only APIs: instant SWR load + offline viewing
              urlPattern: ({ sameOrigin, request, url }) => {
                if (!sameOrigin || request.method !== 'GET') return false;
                const p = url.pathname;
                return p === '/api/changelog' || p === '/api/subscription/pricing';
              },
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'public-api-cache',
                cacheableResponse: {
                  statuses: [200],
                },
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 10 * 60, // 10 minutes
                },
              },
            },
            {
              // Public bio profiles & roadmap: NetworkFirst (2s timeout) so signed-in owners
              // always see immediate edits/votes while anonymous visitors hit CF edge cache
              // (<20ms) and offline visits fall back cleanly to cache.
              urlPattern: ({ sameOrigin, request, url }) => {
                if (!sameOrigin || request.method !== 'GET') return false;
                const p = url.pathname;
                if (p === '/api/changelog/roadmap') return true;
                return (
                  /^\/api\/bio\/[a-zA-Z0-9_-]{3,30}$/.test(p) &&
                  p.toLowerCase() !== '/api/bio/me' &&
                  p.toLowerCase() !== '/api/bio/toggle'
                );
              },
              handler: 'NetworkFirst',
              options: {
                cacheName: 'dynamic-public-api-cache',
                networkTimeoutSeconds: 2,
                cacheableResponse: {
                  statuses: [200],
                },
                expiration: {
                  maxEntries: 30,
                  maxAgeSeconds: 30 * 60, // 30 minutes
                },
              },
            },
            {
              // SPA document navigations (excluding /api, internal, and short-link/preview redirects):
              // NetworkFirst ensures fresh index.html whenever online, falling back to cached HTML
              // or precached index.html within 3s when offline or on flaky mobile networks.
              urlPattern: ({ sameOrigin, request, url }) => {
                if (!sameOrigin || request.mode !== 'navigate') return false;
                const p = url.pathname;
                if (p.startsWith('/api') || p.startsWith('/__') || p.startsWith('/quiz')) return false;
                const shortLinkRe =
                  /^\/(?!(login|register|verify-email|verify-otp|forgot-password|reset-password|account-suspended|pricing|redeem|terms|privacy|cookies|changelog|roadmap|easter|dev|404|teapot|u|dashboard|admin|admin-console)(?=$|\/))[a-zA-Z0-9_-]{1,50}\+?$/;
                return !shortLinkRe.test(p);
              },
              handler: 'NetworkFirst',
              options: {
                cacheName: 'html-shell',
                networkTimeoutSeconds: 3,
                cacheableResponse: {
                  statuses: [200],
                },
                precacheFallback: {
                  fallbackURL: 'index.html',
                },
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 7 * 24 * 60 * 60, // 7 days
                },
              },
            },
            {
              // Immutable content-hashed Vite bundles (/assets/*) — versioned per build so
              // previous chunks stay available on open tabs until reload, then get pruned cleanly.
              urlPattern: ({ sameOrigin, url }) =>
                sameOrigin && url.pathname.startsWith('/assets/'),
              handler: 'CacheFirst',
              options: {
                cacheName: `static-assets-${appBuildId}`,
                cacheableResponse: {
                  statuses: [200],
                },
                expiration: {
                  maxEntries: 250,
                  maxAgeSeconds: 30 * 24 * 60 * 60, // 30 days
                },
              },
            },
            {
              // Non-hashed same-origin scripts/styles/workers — keep StaleWhileRevalidate
              // (Avoids caching third-party scripts like Razorpay checkout or Turnstile)
              urlPattern: ({ sameOrigin, request }) =>
                sameOrigin &&
                (request.destination === 'script' ||
                  request.destination === 'style' ||
                  request.destination === 'worker'),
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'static-resources',
                cacheableResponse: {
                  statuses: [0, 200],
                },
                expiration: {
                  maxEntries: 60,
                  maxAgeSeconds: 30 * 24 * 60 * 60, // 30 days
                },
              },
            },
            {
              // Same-origin images only with status 200 (avoids Chromium ~7MB opaque-response quota padding)
              urlPattern: ({ sameOrigin, request }) =>
                sameOrigin && request.destination === 'image',
              handler: 'CacheFirst',
              options: {
                cacheName: 'images-cache',
                cacheableResponse: {
                  statuses: [200],
                },
                expiration: {
                  maxEntries: 60,
                  maxAgeSeconds: 30 * 24 * 60 * 60,
                },
              },
            },
            {
              urlPattern: ({ request }) => request.destination === 'font',
              handler: 'CacheFirst',
              options: {
                cacheName: 'static-fonts',
                cacheableResponse: {
                  statuses: [0, 200],
                },
                expiration: {
                  maxEntries: 30,
                  maxAgeSeconds: 365 * 24 * 60 * 60, // 1 year
                },
              },
            },
          ],
        },
        // Icons/images are already matched by globPatterns above; only list non-globbed assets here
        // to avoid duplicate entries in dist/sw.js precache manifest.
        includeAssets: [
          'robots.txt',
        ],
        manifest: {
          id: '/',
          name: 'Link Snap',
          short_name: 'LinkSnap',
          description: 'Advanced URL Shortener with Analytics',
          lang: 'en',
          dir: 'ltr',
          theme_color: '#030712',
          background_color: '#030712', // gray-950 to match app
          display: 'standalone',
          display_override: ['window-controls-overlay', 'standalone'],
          orientation: 'any',
          categories: ['utilities', 'productivity'],
          launch_handler: { client_mode: 'focus-existing' },
          start_url: '/',
          scope: '/',
          shortcuts: [
            {
              name: 'Overview',
              short_name: 'Overview',
              description: 'Open your Link Snap dashboard overview',
              url: '/dashboard/overview',
              icons: [{ src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
            },
            {
              name: 'My Links',
              short_name: 'Links',
              description: 'Manage and shorten your links',
              url: '/dashboard/links',
              icons: [{ src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
            },
            {
              name: 'Analytics',
              short_name: 'Analytics',
              description: 'View link click analytics',
              url: '/dashboard/analytics',
              icons: [{ src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
            },
          ],
          icons: [
            {
              src: 'pwa-64x64.png',
              sizes: '64x64',
              type: 'image/png',
            },
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
            },
            {
              src: 'maskable-icon-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        devOptions: {
          enabled: false // Disable PWA in development to avoid caching issues
        }
      }),
    ],
    build: {
      // Enable module preload polyfill for older browsers
      modulePreload: {
        polyfill: true,
      },
      // Optimize chunk splitting for better caching (Vite 8 Rolldown native options)
      rolldownOptions: {
        output: {
          manualChunks: (id) => {
            // Vendor chunks
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/react-router/')) {
              return 'react-vendor'
            }
            if (id.includes('node_modules/clsx/') || id.includes('node_modules/tailwind-merge/')) {
              return 'ui-vendor'
            }
            if (id.includes('node_modules/recharts/')) {
              return 'chart-vendor'
            }
            if (id.includes('node_modules/qrcode.react/')) {
              return 'qr-vendor'
            }

            // Heavy components
            if (
              id.includes('/src/components/admin/ChangelogManager.jsx') ||
              id.includes('/src/components/admin/SystemHealthCard.jsx')
            ) {
              return 'admin-components'
            }

            return undefined
          },
        },
        // Preserve tree-shaking by keeping entry signatures
        preserveEntrySignatures: 'strict',
        treeshake: {
          moduleSideEffects: 'no-external',
          propertyReadSideEffects: false,
        },
      },
      // Optimize chunk size warnings
      chunkSizeWarningLimit: 1000,
      // Use Vite 8 native Oxc JS minifier and LightningCSS for faster, smaller builds
      minify: 'oxc',
      // CSS code splitting for better caching
      cssCodeSplit: true,
      // Native LightningCSS minification
      cssMinify: 'lightningcss',
      // Optimize assets
      assetsInlineLimit: 4096, // Inline assets < 4kb as base64
      // Source maps for production debugging (optional)
      sourcemap: false,
      // Target modern browsers for smaller bundles and ES2023 built-ins (.toSorted/.toReversed)
      target: 'es2023',
      // Enable CSS minification
      reportCompressedSize: false, // Faster builds
    },
    server: {
      port: 3000,
      host: true,
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Origin-Agent-Cluster': '?1',
        'X-Frame-Options': 'DENY',
        'X-Content-Type-Options': 'nosniff',
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), run-ad-auction=(), join-ad-interest-group=(), browsing-topics=(), publickey-credentials-get=(self), payment=(self "https://checkout.razorpay.com" "https://api.razorpay.com" "https://*.razorpay.com" "https://razorpay.com"), clipboard-write=(self), clipboard-read=(self), fullscreen=(self)',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com https://ajax.cloudflare.com https://challenges.cloudflare.com https://checkout.razorpay.com https://api.razorpay.com https://cdn.razorpay.com https://*.razorpay.com https://razorpay.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; frame-src 'self' https://challenges.cloudflare.com https://checkout.razorpay.com https://api.razorpay.com https://*.razorpay.com https://razorpay.com; connect-src 'self' http://localhost:5000 ws://localhost:5000 ws://localhost:3000 https://api.lksnp.qzz.io wss://api.lksnp.qzz.io https://lksnp.qzz.io https://beta.lksnp.qzz.io wss://beta.lksnp.qzz.io https://api-beta.lksnp.qzz.io wss://api-beta.lksnp.qzz.io https://cloudflareinsights.com https://static.cloudflareinsights.com https://challenges.cloudflare.com https://checkout.razorpay.com https://api.razorpay.com https://*.razorpay.com https://razorpay.com; base-uri 'self'; form-action 'self' https://checkout.razorpay.com https://api.razorpay.com https://*.razorpay.com https://razorpay.com; frame-ancestors 'none'; object-src 'none'; worker-src 'self' blob:; manifest-src 'self';"
      },
      proxy: {
        '/api': {
          target: 'http://localhost:5000',
          changeOrigin: true,
          secure: false,
          // Forward the original client IP to the backend for IP whitelisting
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq, req) => {
              // Get the real client IP from the incoming request
              const clientIP = req.socket.remoteAddress;
              if (clientIP) {
                // Set X-Forwarded-For header so backend can see original IP
                proxyReq.setHeader('X-Forwarded-For', clientIP);
                proxyReq.setHeader('X-Real-IP', clientIP);
              }
            });
          },
        },
      },
    },
  }
})
