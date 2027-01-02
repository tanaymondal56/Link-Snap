import { useState, useEffect } from 'react';
import { Link } from 'react-router';
import { Helmet } from 'react-helmet-async';
import {
  ArrowLeft,
  Cookie,
  Calendar,
  Mail,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  SlidersHorizontal,
  Database,
  Globe,
} from 'lucide-react';

const COOKIE_CONSENT_KEY = 'linksnap_cookie_consent';

const readStoredConsent = () => {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(COOKIE_CONSENT_KEY);
  } catch {
    return null;
  }
};

const readBrowserPrivacySignals = () => {
  if (typeof navigator === 'undefined') {
    return { gpc: false, dnt: false };
  }
  const gpc = navigator.globalPrivacyControl === true;
  const dnt =
    navigator.doNotTrack === '1' ||
    navigator.doNotTrack === 'yes' ||
    (typeof window !== 'undefined' && window.doNotTrack === '1');
  return { gpc, dnt };
};

const CookiePage = () => {
  const lastUpdated = 'January 2, 2027';
  const [consentChoice, setConsentChoice] = useState(() => readStoredConsent());
  const [savedNotice, setSavedNotice] = useState('');
  const signals = readBrowserPrivacySignals();

  useEffect(() => {
    const syncConsent = (event) => {
      const mode = event?.detail?.mode;
      if (mode === null || typeof mode === 'string') {
        setConsentChoice(mode);
      } else {
        setConsentChoice(readStoredConsent());
      }
    };
    window.addEventListener('linksnap:cookie-consent-updated', syncConsent);
    return () => window.removeEventListener('linksnap:cookie-consent-updated', syncConsent);
  }, []);

  const updatePreference = (mode) => {
    try {
      if (mode === null) {
        localStorage.removeItem(COOKIE_CONSENT_KEY);
      } else {
        localStorage.setItem(COOKIE_CONSENT_KEY, mode);
      }
      window.dispatchEvent(new CustomEvent('linksnap:cookie-consent-updated', { detail: { mode } }));
    } catch {
      // Ignore storage failures in strict private browsing
    }
    setConsentChoice(mode);
    setSavedNotice(
      mode === 'essential'
        ? 'Saved: Essential security cookies only.'
        : mode === 'all'
          ? 'Saved: Essential + functional preferences enabled.'
          : 'Preference cleared. The notice banner can be shown again.'
    );
  };

  return (
    <div className="min-h-screen bg-gray-950 text-white overflow-x-clip">
      <Helmet>
        <title>Cookie &amp; Storage Policy | Link Snap</title>
        <meta
          name="description"
          content="Link Snap Cookie & Storage Policy: strictly necessary authentication and CSRF cookies only, zero tracking or advertising cookies, 100% cookieless redirect analytics, and automatic Global Privacy Control (GPC) support."
        />
      </Helmet>

      {/* Sticky Sub-Header (docked cleanly below PublicLayout h-16 navbar) */}
      <div className="border-b border-white/10 bg-gray-900/80 backdrop-blur-md sticky top-16 z-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              to="/"
              className="p-2 hover:bg-white/10 rounded-lg transition-colors shrink-0"
              aria-label="Back to Home"
            >
              <ArrowLeft size={20} />
            </Link>
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2 bg-gradient-to-br from-amber-500 to-orange-600 rounded-lg shrink-0">
                <Cookie size={18} />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-bold truncate">
                  Cookie &amp; Storage Policy
                </h1>
                <p className="text-xs text-gray-400 hidden sm:block">
                  Zero Tracking Cookies · Cookieless Redirect Analytics
                </p>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-gray-400 shrink-0">
            <Calendar size={13} />
            <span>{lastUpdated}</span>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
        {/* Zero Tracking Highlight */}
        <div className="mb-8 rounded-2xl bg-gradient-to-br from-amber-500/10 via-gray-900/80 to-emerald-500/10 border border-amber-500/20 p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-xl bg-emerald-500/15 text-emerald-400 shrink-0 mt-0.5">
              <ShieldCheck size={20} />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-semibold text-white mb-2">
                No Tracking Cookies. No Ad Pixels. Cookieless Link Analytics.
              </h2>
              <p className="text-sm text-gray-300 leading-relaxed">
                Link Snap sets <strong className="text-white">strictly necessary cookies</strong>{' '}
                only for account authentication, CSRF protection, cryptographic session binding
                (DBSC), and password-protected link unlocks. We do <strong>not</strong> place
                analytics cookies, behavioral advertising cookies, or third-party tracking pixels on
                your browser—and clicking a Link Snap short URL sets <strong>zero</strong> tracking
                cookies.
              </p>
            </div>
          </div>
        </div>

        {/* Live Privacy Signal & Preference Control Panel */}
        <section
          aria-label="Cookie preferences and browser privacy signals"
          className="mb-10 rounded-2xl bg-gray-900/60 border border-white/10 p-5 sm:p-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-4">
            <div className="flex items-center gap-2.5">
              <SlidersHorizontal size={18} className="text-purple-400 shrink-0" />
              <h2 className="text-base sm:text-lg font-semibold text-white">
                Your Privacy Signal &amp; Storage Preferences
              </h2>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${
                  signals.gpc
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                    : 'bg-white/5 border-white/10 text-gray-400'
                }`}
              >
                {signals.gpc ? <CheckCircle2 size={13} /> : <Globe size={13} />}
                <span>Sec-GPC: {signals.gpc ? 'Active & Honored' : 'Not Detected'}</span>
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${
                  signals.dnt
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                    : 'bg-white/5 border-white/10 text-gray-400'
                }`}
              >
                {signals.dnt ? <CheckCircle2 size={13} /> : <Globe size={13} />}
                <span>DNT: {signals.dnt ? 'Active & Honored' : 'Not Detected'}</span>
              </span>
            </div>
          </div>

          <p className="text-xs sm:text-sm text-gray-300 mb-4 leading-relaxed">
            Current stored preference:{' '}
            <strong className="text-white">
              {consentChoice === 'essential'
                ? 'Essential Security Cookies Only'
                : consentChoice === 'all'
                  ? 'Essential + Functional UX Storage'
                  : signals.gpc
                    ? 'Essential Only (Auto-honored via Global Privacy Control)'
                    : 'Default (Essential Only until selected)'}
            </strong>
            . You can change this preference at any time with one click, free of charge.
          </p>

          <div className="flex flex-wrap gap-2.5 text-xs sm:text-sm">
            <button
              type="button"
              onClick={() => updatePreference('essential')}
              className={`px-3.5 py-2 rounded-xl border font-medium transition-colors cursor-pointer ${
                consentChoice === 'essential'
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200'
                  : 'bg-white/5 border-white/10 text-gray-200 hover:bg-white/10'
              }`}
            >
              Use Essential Only
            </button>
            <button
              type="button"
              onClick={() => updatePreference('all')}
              className={`px-3.5 py-2 rounded-xl border font-medium transition-colors cursor-pointer ${
                consentChoice === 'all'
                  ? 'bg-purple-500/20 border-purple-500/40 text-purple-200'
                  : 'bg-white/5 border-white/10 text-gray-200 hover:bg-white/10'
              }`}
            >
              Allow Functional UX Storage
            </button>
            {consentChoice && (
              <button
                type="button"
                onClick={() => updatePreference(null)}
                className="px-3.5 py-2 rounded-xl border border-white/10 text-gray-400 hover:text-white hover:bg-white/5 transition-colors cursor-pointer"
              >
                Reset Choice
              </button>
            )}
          </div>

          {savedNotice && (
            <p className="mt-3 text-xs text-emerald-400" role="status">
              {savedNotice}
            </p>
          )}
        </section>

        <div className="space-y-10 text-gray-300 leading-relaxed">
          {/* 1. What Are Cookies & Storage Technologies */}
          <section>
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              1. What Are Cookies &amp; Browser Storage Technologies?
            </h2>
            <p className="text-sm sm:text-base">
              Cookies are small text files sent by a web server to your browser. Modern web apps and
              Progressive Web Apps (PWAs) also use browser-side storage APIs such as{' '}
              <code className="text-xs bg-white/10 px-1.5 py-0.5 rounded">localStorage</code>,{' '}
              <code className="text-xs bg-white/10 px-1.5 py-0.5 rounded">sessionStorage</code>, and
              Service Worker Cache Storage. Under laws such as the EU ePrivacy Directive, UK PECR
              (as amended by the Data (Use and Access) Act 2025), and Quebec Law 25, we disclose all
              storage and access technologies transparently below.
            </p>
          </section>

          {/* 2. Categories We Use (and Don't Use) */}
          <section>
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              2. Categories of Technologies We Use
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4">
                <div className="flex items-center gap-2 text-emerald-400 font-semibold text-sm mb-2">
                  <CheckCircle2 size={16} />
                  <span>Strictly Necessary</span>
                </div>
                <p className="text-xs text-gray-300 leading-relaxed">
                  Required for secure login sessions, CSRF attack defense, hardware-bound DBSC
                  sessions, and unlocking password-protected links. Always active when you sign in.
                </p>
              </div>

              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4">
                <div className="flex items-center gap-2 text-blue-400 font-semibold text-sm mb-2">
                  <Database size={16} />
                  <span>Functional UX Storage</span>
                </div>
                <p className="text-xs text-gray-300 leading-relaxed">
                  Browser-local state (never shared with ad networks) that remembers your cookie
                  choice, unseen changelog badge, unsaved link form drafts, and PWA offline assets.
                </p>
              </div>

              <div className="rounded-xl bg-rose-500/5 border border-rose-500/20 p-4">
                <div className="flex items-center gap-2 text-rose-300 font-semibold text-sm mb-2">
                  <XCircle size={16} />
                  <span>Analytics &amp; Ad Cookies</span>
                </div>
                <p className="text-xs text-gray-300 leading-relaxed">
                  <strong>None used.</strong> Link Snap does not deploy Google Analytics, Meta
                  Pixels, cross-site trackers, or ad-targeting cookies. Link analytics are 100%
                  cookieless.
                </p>
              </div>
            </div>
          </section>

          {/* 3. First-Party Cookies Inventory */}
          <section>
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              3. First-Party Cookies Set by Link Snap
            </h2>
            <p className="text-sm text-gray-400 mb-3">
              These cookies are set only when you authenticate into Link Snap or unlock a
              password-protected short link—never during normal public browsing or standard link
              redirects.
            </p>
            <div className="rounded-xl border border-white/10 bg-gray-900/40 overflow-x-auto">
              <table className="w-full min-w-[600px] text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-white/10 bg-white/5 text-gray-300">
                    <th className="py-3 px-4 font-semibold">Cookie Name</th>
                    <th className="py-3 px-4 font-semibold">Category</th>
                    <th className="py-3 px-4 font-semibold">Attributes</th>
                    <th className="py-3 px-4 font-semibold">Duration</th>
                    <th className="py-3 px-4 font-semibold">Purpose</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-gray-300">
                  <tr>
                    <td className="py-3 px-4 font-mono text-xs text-white">access_token</td>
                    <td className="py-3 px-4">Strictly Necessary</td>
                    <td className="py-3 px-4 text-xs">HttpOnly, Secure, SameSite</td>
                    <td className="py-3 px-4">15 minutes</td>
                    <td className="py-3 px-4">Short-lived JWT authenticating API &amp; dashboard requests</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-mono text-xs text-white">jwt</td>
                    <td className="py-3 px-4">Strictly Necessary</td>
                    <td className="py-3 px-4 text-xs">HttpOnly, Secure, SameSite</td>
                    <td className="py-3 px-4">30 days</td>
                    <td className="py-3 px-4">Rotating refresh token maintaining your signed-in session</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-mono text-xs text-white">XSRF-TOKEN</td>
                    <td className="py-3 px-4">Strictly Necessary</td>
                    <td className="py-3 px-4 text-xs">Secure, SameSite</td>
                    <td className="py-3 px-4">Session / auth cycle</td>
                    <td className="py-3 px-4">Double-submit Cross-Site Request Forgery (CSRF) protection</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-mono text-xs text-white">
                      __Host-session, __Secure-session, dbsc_session
                    </td>
                    <td className="py-3 px-4">Strictly Necessary</td>
                    <td className="py-3 px-4 text-xs">HttpOnly, Secure, SameSite=Lax</td>
                    <td className="py-3 px-4">Session</td>
                    <td className="py-3 px-4">
                      Device Bound Session Credentials (DBSC) cryptographic anti-session-hijacking
                      binding on supported browsers
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-mono text-xs text-white">
                      pwd_unlocked_&lt;shortId&gt;
                    </td>
                    <td className="py-3 px-4">Strictly Necessary</td>
                    <td className="py-3 px-4 text-xs">HttpOnly, Secure, SameSite</td>
                    <td className="py-3 px-4">15 minutes</td>
                    <td className="py-3 px-4">
                      Temporary signed unlock token after entering the password for a protected link
                      preview
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 4. Local Storage, Session Storage & PWA Cache */}
          <section>
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              4. Browser Local Storage, Session Storage &amp; PWA Cache
            </h2>
            <div className="rounded-xl border border-white/10 bg-gray-900/40 overflow-x-auto">
              <table className="w-full min-w-[580px] text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-white/10 bg-white/5 text-gray-300">
                    <th className="py-3 px-4 font-semibold">Storage Key / Mechanism</th>
                    <th className="py-3 px-4 font-semibold">Type</th>
                    <th className="py-3 px-4 font-semibold">Lifetime</th>
                    <th className="py-3 px-4 font-semibold">Purpose</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-gray-300">
                  <tr>
                    <td className="py-3 px-4 font-mono text-xs text-white">
                      linksnap_cookie_consent
                    </td>
                    <td className="py-3 px-4">localStorage</td>
                    <td className="py-3 px-4">Persistent until cleared</td>
                    <td className="py-3 px-4">Remembers your privacy banner choice</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-mono text-xs text-white">
                      Version &amp; changelog seen flags
                    </td>
                    <td className="py-3 px-4">localStorage</td>
                    <td className="py-3 px-4">Persistent until cleared</td>
                    <td className="py-3 px-4">
                      Shows/hides the &ldquo;What&apos;s New&rdquo; indicator and PWA update prompts
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-mono text-xs text-white">
                      User-scoped SWR cache &amp; link drafts
                    </td>
                    <td className="py-3 px-4">localStorage / memory</td>
                    <td className="py-3 px-4">Cleared on logout</td>
                    <td className="py-3 px-4">
                      Preserves unsaved link form drafts and enables instant dashboard navigation
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-mono text-xs text-white">
                      External-link warning &amp; UI session hints
                    </td>
                    <td className="py-3 px-4">sessionStorage</td>
                    <td className="py-3 px-4">Single browser tab</td>
                    <td className="py-3 px-4">
                      Tab-scoped UI preferences automatically deleted when you close the tab
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-mono text-xs text-white">
                      Service Worker PWA Cache
                    </td>
                    <td className="py-3 px-4">Cache Storage</td>
                    <td className="py-3 px-4">Updated on new releases</td>
                    <td className="py-3 px-4">
                      Caches static application bundles (JS/CSS/icons) for fast loads and offline
                      resilience—never caches private API credentials
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 5. Third-Party Cookies & Edge Security */}
          <section>
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              5. Third-Party &amp; Edge Security Cookies
            </h2>
            <p className="text-sm sm:text-base mb-3">
              Link Snap does not load third-party advertising networks or social-tracking widgets.
              Third-party cookies may only appear in two strictly scoped situations:
            </p>
            <ul className="list-disc list-inside space-y-2 ml-2 text-sm sm:text-base">
              <li>
                <strong className="text-white">Payment Checkout (Razorpay / Lemon Squeezy):</strong>{' '}
                Only when you initiate a paid upgrade on our{' '}
                <Link to="/pricing" className="text-blue-400 hover:underline">
                  Pricing
                </Link>{' '}
                page or open your billing portal; governed by Razorpay&apos;s and Lemon
                Squeezy&apos;s respective privacy and cookie policies.
              </li>
              <li>
                <strong className="text-white">Cloudflare Edge &amp; Optional Turnstile:</strong>{' '}
                Cloudflare may set strictly necessary bot-management or security tokens (such as{' '}
                <code className="text-xs bg-white/10 px-1 rounded">__cf_bm</code> or Turnstile
                verification tokens when anonymous Turnstile protection is enabled) solely to defend
                against automated abuse and DDoS attacks.
              </li>
            </ul>
          </section>

          {/* 6. Global Privacy Control (GPC) & Regional Cookie Compliance */}
          <section>
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              6. Global Privacy Control (Sec-GPC), DNT &amp; Regional Standards
            </h2>
            <p className="text-sm sm:text-base mb-3">
              Link Snap automatically recognizes and honors{' '}
              <strong className="text-white">Global Privacy Control (Sec-GPC: 1)</strong> and{' '}
              <strong className="text-white">Do Not Track (DNT: 1)</strong> signals across both our
              web app and shortened link redirects:
            </p>
            <ul className="list-disc list-inside space-y-2 ml-2 text-sm sm:text-base">
              <li>
                On our web app, an active <code className="text-xs bg-white/10 px-1 rounded">Sec-GPC</code>{' '}
                signal is honored automatically by defaulting your preference to Essential Only.
              </li>
              <li>
                On shortened link redirects, <code className="text-xs bg-white/10 px-1 rounded">Sec-GPC: 1</code>{' '}
                or <code className="text-xs bg-white/10 px-1 rounded">DNT: 1</code> switches our
                cookieless analytics into Privacy-Restricted Mode (omitting daily hashes, city,
                region, timezone, language, and hardware brand).
              </li>
              <li>
                This design aligns with the EU ePrivacy Directive &amp; CNIL cookieless guidelines,
                UK PECR as amended by the Data (Use and Access) Act 2025, California CCPA/CPRA &amp;
                mandatory GPC U.S. state laws (CO, TX, CT, OR, NJ, MD, MN, DE, MT, NE, NH), India
                DPDP Act &amp; Rules, Brazil LGPD, and Quebec Law 25.
              </li>
            </ul>
          </section>

          {/* 7. Managing Cookies in Your Browser */}
          <section>
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              7. Managing or Clearing Cookies in Your Browser
            </h2>
            <p className="text-sm sm:text-base mb-3">
              In addition to the preference controls at the top of this page, you can inspect,
              block, or clear cookies and site storage directly in your browser:
            </p>
            <ul className="list-disc list-inside space-y-1.5 ml-2 text-sm sm:text-base">
              <li>
                <strong className="text-white">Chrome / Edge / Brave:</strong> Settings → Privacy
                and security → Third-party cookies / Site data
              </li>
              <li>
                <strong className="text-white">Firefox:</strong> Settings → Privacy &amp; Security →
                Cookies and Site Data (also supports built-in Global Privacy Control)
              </li>
              <li>
                <strong className="text-white">Safari:</strong> Settings → Privacy → Manage Website
                Data
              </li>
            </ul>
            <p className="mt-4 text-xs sm:text-sm text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-xl p-3.5">
              Note: Blocking strictly necessary authentication cookies (
              <code className="text-xs bg-white/10 px-1 rounded">access_token</code>,{' '}
              <code className="text-xs bg-white/10 px-1 rounded">jwt</code>,{' '}
              <code className="text-xs bg-white/10 px-1 rounded">XSRF-TOKEN</code>) will prevent you
              from signing in to the Link Snap dashboard, though clicking public shortened links
              will continue to work normally without any cookies.
            </p>
          </section>

          {/* 8. Contact */}
          <section>
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">8. Contact Us</h2>
            <p className="text-sm sm:text-base">
              Questions about cookies, browser storage, or our cookieless analytics? Reach our
              Privacy &amp; Compliance team:
            </p>
            <div className="mt-3 flex items-center gap-2 text-emerald-400 text-sm">
              <Mail size={16} className="shrink-0" />
              <a href="mailto:privacy@lksnp.qzz.io" className="hover:underline break-all">
                privacy@lksnp.qzz.io
              </a>
            </div>
          </section>
        </div>

        {/* Footer Navigation */}
        <div className="mt-14 pt-8 border-t border-white/10 flex flex-wrap items-center gap-4 text-sm">
          <Link to="/privacy" className="text-gray-400 hover:text-white transition-colors">
            Privacy Policy
          </Link>
          <span className="text-gray-600">•</span>
          <Link to="/terms" className="text-gray-400 hover:text-white transition-colors">
            Terms of Service
          </Link>
          <span className="text-gray-600">•</span>
          <Link to="/" className="text-gray-400 hover:text-white transition-colors">
            Back to Home
          </Link>
        </div>
      </div>
    </div>
  );
};

export default CookiePage;
