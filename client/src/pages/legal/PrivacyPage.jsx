import { Link } from 'react-router';
import { Helmet } from 'react-helmet-async';
import {
  ArrowLeft,
  Shield,
  ShieldCheck,
  Calendar,
  Mail,
  CheckCircle2,
  XCircle,
  Globe,
  Lock,
  Clock,
  Server,
  UserCheck,
  AlertTriangle,
  FileText,
} from 'lucide-react';

const SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'collected', label: 'Data We Collect' },
  { id: 'analytics', label: 'Cookieless Analytics' },
  { id: 'security-ip', label: 'Security IP Use' },
  { id: 'legal-bases', label: 'Legal Bases' },
  { id: 'retention', label: 'Retention' },
  { id: 'subprocessors', label: 'Sub-Processors' },
  { id: 'rights', label: 'Your Rights' },
  { id: 'regional', label: 'Regional Laws' },
  { id: 'breach', label: 'Breach Notice' },
  { id: 'contact', label: 'Contact & Grievance' },
];

const PrivacyPage = () => {
  const lastUpdated = 'January 2, 2027';

  return (
    <div className="min-h-screen bg-gray-950 text-white overflow-x-clip">
      <Helmet>
        <title>Privacy Policy | Link Snap</title>
        <meta
          name="description"
          content="Link Snap Privacy Policy: privacy-first cookieless link analytics, zero raw IP storage in analytics, automatic Global Privacy Control (GPC) support, and global compliance across DPDP, GDPR, UK DUAA, CCPA/CPRA, LGPD, and Quebec Law 25."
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
              <div className="p-2 bg-gradient-to-br from-emerald-500 to-teal-600 rounded-lg shrink-0">
                <Shield size={18} />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-bold truncate">Privacy Policy</h1>
                <p className="text-xs text-gray-400 hidden sm:block">
                  Privacy-by-Design &amp; Global Compliance Notice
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
        {/* Privacy-at-a-Glance Summary Card */}
        <div className="mb-8 rounded-2xl bg-gradient-to-br from-emerald-500/10 via-gray-900/80 to-teal-500/10 border border-emerald-500/20 p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-xl bg-emerald-500/15 text-emerald-400 shrink-0 mt-0.5">
              <ShieldCheck size={20} />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-semibold text-white mb-2">
                Privacy-First Architecture at a Glance
              </h2>
              <p className="text-sm text-gray-300 leading-relaxed mb-4">
                Link Snap is engineered to deliver useful URL shortening, Link-in-Bio, and click
                analytics without surveillance. We do <strong>not</strong> sell or share personal
                information for behavioral advertising, we do <strong>not</strong> drop tracking
                cookies on shortened links, and we never store raw visitor IP addresses in our
                analytics database.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-gray-200">
                <div className="flex items-center gap-2 bg-gray-950/60 border border-white/5 rounded-xl px-3 py-2">
                  <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
                  <span>100% cookieless redirect click analytics</span>
                </div>
                <div className="flex items-center gap-2 bg-gray-950/60 border border-white/5 rounded-xl px-3 py-2">
                  <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
                  <span>Zero raw visitor IPs stored in Analytics records</span>
                </div>
                <div className="flex items-center gap-2 bg-gray-950/60 border border-white/5 rounded-xl px-3 py-2">
                  <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
                  <span>24-hour rotating salted HMAC hash for unique counts</span>
                </div>
                <div className="flex items-center gap-2 bg-gray-950/60 border border-white/5 rounded-xl px-3 py-2">
                  <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
                  <span>Automatic Global Privacy Control (Sec-GPC) &amp; DNT support</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Quick Jump Navigation */}
        <nav
          aria-label="Privacy policy sections"
          className="mb-10 p-4 rounded-2xl bg-gray-900/50 border border-white/10"
        >
          <p className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-3">
            On This Page
          </p>
          <div className="flex flex-wrap gap-2">
            {SECTIONS.map((s) => (
              <a
                key={s.id}
                href={`#${s.id}`}
                className="text-xs px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-gray-300 hover:text-white border border-white/5 transition-colors"
              >
                {s.label}
              </a>
            ))}
          </div>
        </nav>

        <div className="space-y-10 text-gray-300 leading-relaxed">
          {/* 1. Overview & Scope */}
          <section id="overview" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              1. Introduction, Scope &amp; Data Roles
            </h2>
            <p className="mb-3">
              This Privacy Policy explains how <strong>Link Snap</strong> (&ldquo;we&rdquo;,
              &ldquo;us&rdquo;, or &ldquo;our&rdquo;) collects, processes, protects, and deletes
              information when you visit our web application, create an account, publish a
              Link-in-Bio profile (<code className="text-xs bg-white/10 px-1.5 py-0.5 rounded">/u/:username</code>),
              or click a shortened link hosted on our domains (including{' '}
              <code className="text-xs bg-white/10 px-1.5 py-0.5 rounded">lksnp.qzz.io</code>).
            </p>
            <p className="mb-3">
              Depending on your interaction with Link Snap, we operate in two clearly defined
              capacities:
            </p>
            <ul className="list-disc list-inside space-y-2 ml-2 text-sm sm:text-base">
              <li>
                <strong className="text-white">Account Holders &amp; Website Visitors:</strong> Link
                Snap acts as the Data Controller (or <em>Data Fiduciary</em> under India&apos;s DPDP
                Act) for account registration, authentication, subscriptions, Link-in-Bio settings,
                and platform security.
              </li>
              <li>
                <strong className="text-white">Shortened Link Visitors:</strong> When an end user
                clicks a Link Snap shortened URL, we route the request to the destination URL and
                generate strictly anonymous, cookieless statistical insights for the link creator.
              </li>
            </ul>
          </section>

          {/* 2. Information We Collect */}
          <section id="collected" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              2. Itemized Notice of Information We Collect
            </h2>
            <p className="mb-4 text-sm sm:text-base">
              In accordance with global transparency standards (including GDPR Articles 13–14 and
              India DPDP Rules Rule 3 itemized notice), below is the exact breakdown of data we
              process:
            </p>

            <div className="space-y-4">
              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4 sm:p-5">
                <h3 className="text-base sm:text-lg font-semibold text-white mb-2">
                  2.1 Account &amp; Profile Data (Registered Users)
                </h3>
                <ul className="list-disc list-inside space-y-1.5 text-sm text-gray-300">
                  <li>
                    <strong className="text-white">Identity &amp; Credentials:</strong> Email
                    address, chosen username (and username change timestamps), and your password
                    stored exclusively as a one-way cryptographic hash (bcrypt, 12 salt rounds).
                    Verification OTPs and password reset tokens are hashed at rest using SHA-256.
                  </li>
                  <li>
                    <strong className="text-white">Optional Profile Details:</strong> First name,
                    last name, phone number, company, website, short bio, and avatar image you
                    voluntarily provide.
                  </li>
                  <li>
                    <strong className="text-white">Platform Identifiers:</strong> System-assigned
                    support identifier (Snap ID) and community badge identifier (Elite ID).
                  </li>
                  <li>
                    <strong className="text-white">Public Link-in-Bio Content:</strong> Display
                    name, bio description, custom theme colors, social links, and pinned short URLs
                    if you choose to enable your public Link-in-Bio page.
                  </li>
                </ul>
              </div>

              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4 sm:p-5">
                <h3 className="text-base sm:text-lg font-semibold text-white mb-2">
                  2.2 Shortened Link &amp; Routing Data
                </h3>
                <ul className="list-disc list-inside space-y-1.5 text-sm text-gray-300">
                  <li>
                    Destination URLs, short codes, custom aliases, link titles, activation/expiration
                    timestamps, device-based and time-based redirect rules, and optional
                    bcrypt-hashed link access passwords.
                  </li>
                  <li>
                    Automated safety scan verdicts (safe, phishing, malware, unwanted) from our link
                    safety screening pipeline.
                  </li>
                  <li>
                    Feedback messages, support inquiries, or account suspension appeals you submit.
                  </li>
                </ul>
              </div>

              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4 sm:p-5">
                <h3 className="text-base sm:text-lg font-semibold text-white mb-2">
                  2.3 Subscription &amp; Billing Records
                </h3>
                <p className="text-sm text-gray-300">
                  Paid subscriptions are processed by our payment partners:{' '}
                  <strong className="text-white">Razorpay</strong> (for India / UPI / local cards)
                  and <strong className="text-white">Lemon Squeezy</strong> (Merchant of Record for
                  international transactions and global sales tax/VAT). Link Snap stores only
                  subscription tier, billing cycle, renewal status, and gateway order/customer/payment
                  reference IDs. We <strong>never</strong> receive or store full card numbers, CVVs,
                  or UPI PINs.
                </p>
              </div>
            </div>
          </section>

          {/* 3. Cookieless Privacy-First Analytics */}
          <section id="analytics" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4 flex items-center gap-2">
              <Globe size={22} className="text-emerald-400 shrink-0" />
              <span>3. Privacy-First, Cookieless Click Analytics</span>
            </h2>
            <p className="mb-4 text-sm sm:text-base">
              When someone clicks a Link Snap shortened link, we measure aggregate link performance
              using a <strong className="text-white">strictly cookieless</strong> architecture
              aligned with EU CNIL/EDPB cookieless audience-measurement standards, UK Data (Use and
              Access) Act 2025 statistical exemptions, India&apos;s DPDP Act, and US state privacy
              laws.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-5">
              <div className="rounded-2xl bg-emerald-500/5 border border-emerald-500/20 p-4 sm:p-5 min-w-0">
                <h3 className="text-sm font-semibold text-emerald-300 uppercase tracking-wider mb-3 flex items-center gap-2">
                  <CheckCircle2 size={16} className="shrink-0" />
                  <span>What Analytics Collects</span>
                </h3>
                <ul className="space-y-2 text-xs sm:text-sm text-gray-300">
                  <li>
                    <strong className="text-white">Timestamp:</strong> Click date &amp; UTC hour
                    for time-series trends and peak-activity heatmaps.
                  </li>
                  <li>
                    <strong className="text-white">Coarse Edge GeoIP:</strong> Continent, country,
                    region, city, and timezone inferred solely from Cloudflare edge routing headers
                    (no GPS or street-level lookup).
                  </li>
                  <li>
                    <strong className="text-white">Coarse Technology &amp; Locale:</strong> Device
                    category (Mobile/Desktop/Tablet), coarse hardware brand (e.g., Apple, Samsung —
                    never exact model numbers or serials), OS family, browser family, in-app browser
                    family (e.g., Instagram, WhatsApp, LinkedIn, or standalone), and primary{' '}
                    <code className="text-xs bg-white/10 px-1 rounded">Accept-Language</code> tag
                    (e.g., <code className="text-xs bg-white/10 px-1 rounded">en</code>,{' '}
                    <code className="text-xs bg-white/10 px-1 rounded">hi</code>).
                  </li>
                  <li>
                    <strong className="text-white">Sanitized Attribution:</strong> Referrer
                    hostname only (e.g., <code className="text-xs bg-white/10 px-1 rounded">github.com</code>{' '}
                    — paths &amp; query strings stripped), traffic channel (Direct, Social, Search,
                    Email, Referral), click entry path (redirect, Link-in-Bio, QR, preview, or
                    password unlock), and length-capped UTM parameters (
                    <code className="text-xs bg-white/10 px-1 rounded">utm_source</code>,{' '}
                    <code className="text-xs bg-white/10 px-1 rounded">utm_medium</code>,{' '}
                    <code className="text-xs bg-white/10 px-1 rounded">utm_campaign</code>,{' '}
                    <code className="text-xs bg-white/10 px-1 rounded">utm_term</code>,{' '}
                    <code className="text-xs bg-white/10 px-1 rounded">utm_content</code>).
                  </li>
                  <li>
                    <strong className="text-white">Daily Rotating Unique Hash:</strong> A
                    non-reversible HMAC-SHA256{' '}
                    <code className="text-xs bg-white/10 px-1 rounded">visitorHash</code> computed
                    in memory with a secret salt that automatically rotates and is discarded every
                    24 hours (UTC). The raw IP is discarded immediately and never persisted.
                  </li>
                  <li>
                    <strong className="text-white">Operational &amp; Bot Metadata:</strong>{' '}
                    Automated bot classification &amp; coarse bot category (search crawler, social
                    link preview, monitoring, or other automated traffic) plus device/time redirect
                    match types.
                  </li>
                </ul>
              </div>

              <div className="rounded-2xl bg-rose-500/5 border border-rose-500/20 p-4 sm:p-5 min-w-0">
                <h3 className="text-sm font-semibold text-rose-300 uppercase tracking-wider mb-3 flex items-center gap-2">
                  <XCircle size={16} className="shrink-0" />
                  <span>Strictly NEVER Collected in Analytics</span>
                </h3>
                <ul className="space-y-2 text-xs sm:text-sm text-gray-300">
                  <li>
                    <strong className="text-white">No Raw IP Addresses:</strong> Visitor IP
                    addresses are never written to our Analytics database (not even in truncated
                    form on new click events).
                  </li>
                  <li>
                    <strong className="text-white">No Tracking Cookies:</strong> Zero cookies,
                    localStorage identifiers, or ETag trackers are read or set on link redirects.
                  </li>
                  <li>
                    <strong className="text-white">No Cross-Site Tracking or Ad IDs:</strong> We
                    never track visitors across unrelated websites, never link visits across days,
                    and never collect advertising click IDs (such as{' '}
                    <code className="text-xs bg-white/10 px-1 rounded">fbclid</code> or{' '}
                    <code className="text-xs bg-white/10 px-1 rounded">gclid</code>).
                  </li>
                  <li>
                    <strong className="text-white">No Device Fingerprinting:</strong> Zero canvas,
                    WebGL, audio, font, or high-entropy hardware fingerprinting.
                  </li>
                  <li>
                    <strong className="text-white">No Precise Location (GPS):</strong> Never
                    collects latitude/longitude or device GPS coordinates.
                  </li>
                  <li>
                    <strong className="text-white">No Full Referrer URLs or Account Linking:</strong>{' '}
                    Full referrer paths/query tokens are discarded, and click analytics are never
                    cross-referenced with logged-in user profiles or third-party CRMs.
                  </li>
                </ul>
              </div>
            </div>

            <div className="rounded-xl bg-blue-500/10 border border-blue-500/20 p-4 text-sm">
              <p className="font-semibold text-blue-300 mb-1">
                Automatic Global Privacy Control (Sec-GPC) &amp; Do Not Track (DNT) Honoring
              </p>
              <p className="text-gray-300 leading-relaxed">
                If your browser sends the{' '}
                <code className="text-xs bg-white/10 px-1.5 py-0.5 rounded">Sec-GPC: 1</code>{' '}
                (Global Privacy Control) or{' '}
                <code className="text-xs bg-white/10 px-1.5 py-0.5 rounded">DNT: 1</code> header
                when clicking a Link Snap URL, we automatically engage{' '}
                <strong className="text-white">Privacy-Restricted Mode</strong>: we omit the daily
                salted <code className="text-xs bg-white/10 px-1 rounded">visitorHash</code>, city,
                region, timezone, language tag, and hardware brand, recording only minimal coarse
                aggregates (country, continent, device class, channel, entry path, and bot flag).
              </p>
            </div>
          </section>

          {/* 4. Strictly Segregated Security-Only IP Processing */}
          <section id="security-ip" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4 flex items-center gap-2">
              <Lock size={22} className="text-purple-400 shrink-0" />
              <span>4. Strictly Segregated Security-Only IP Processing</span>
            </h2>
            <p className="mb-3 text-sm sm:text-base">
              While our click analytics store zero raw IP addresses, operating a public URL
              shortener safely requires strictly segregated, transient IP processing exclusively for
              cybersecurity, anti-abuse, and account protection:
            </p>
            <ul className="list-disc list-inside space-y-2 ml-2 text-sm sm:text-base">
              <li>
                <strong className="text-white">Rate Limiting (Redis):</strong> Short-lived sliding
                rate-limit counters (1 minute to 1 hour) in Redis protect against DDoS attacks,
                credential stuffing, and API scraping.
              </li>
              <li>
                <strong className="text-white">Automated IP Jail / Restricted Zone:</strong>{' '}
                Repeated authentication brute-force attempts, honeypot triggers, or burst-bot
                violations trigger temporary, escalating restrictions (15 minutes → 2 hours → 24
                hours maximum) that automatically expire.
              </li>
              <li>
                <strong className="text-white">Authenticated Sessions &amp; Login History:</strong>{' '}
                When you sign in to your Link Snap account, we record session IP, device summary,
                and coarse location so you can inspect active sessions and revoke unauthorized
                devices from{' '}
                <Link to="/dashboard/settings" className="text-blue-400 hover:underline">
                  Account Settings
                </Link>
                . Security login logs (<code className="text-xs bg-white/10 px-1 rounded">LoginHistory</code>)
                are automatically purged after 365 days.
              </li>
              <li>
                <strong className="text-white">Anonymous Link Abuse Prevention:</strong> Temporary
                anti-abuse usage counters (<code className="text-xs bg-white/10 px-1 rounded">AnonUsage</code>)
                with automated TTL expiration—and, when enabled by administrators, Cloudflare
                Turnstile bot verification—prevent spam shortening by unauthenticated visitors.
              </li>
            </ul>
          </section>

          {/* 5. Legal Bases */}
          <section id="legal-bases" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              5. How We Use Information &amp; Legal Bases
            </h2>
            <div className="rounded-xl border border-white/10 bg-gray-900/40 overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-white/10 bg-white/5 text-gray-300">
                    <th className="py-3 px-4 font-semibold">Purpose</th>
                    <th className="py-3 px-4 font-semibold">Legal Basis (GDPR / UK GDPR / LGPD / DPDP)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-gray-300">
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Providing URL shortening, redirects, QR codes &amp; Link-in-Bio
                    </td>
                    <td className="py-3 px-4">
                      Performance of a contract (Art. 6(1)(b)) / Voluntary provision for specified
                      service purpose (DPDP Act)
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Cookieless, anonymous click statistics for link creators
                    </td>
                    <td className="py-3 px-4">
                      Legitimate interest &amp; statistical audience-measurement exemptions (CNIL/EDPB
                      cookieless rules; UK DUAA 2025 PECR exemption) with GPC/DNT opt-out
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Fraud, malware/phishing scanning, rate limiting &amp; session security
                    </td>
                    <td className="py-3 px-4">
                      Legitimate interest in network &amp; information security (Art. 6(1)(f)) /
                      Statutory security safeguards (DPDP Act)
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Billing, tax invoices &amp; statutory compliance
                    </td>
                    <td className="py-3 px-4">
                      Contract performance &amp; legal obligation (Art. 6(1)(c))
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Optional functional preferences &amp; service announcements
                    </td>
                    <td className="py-3 px-4">
                      Consent or strictly necessary functional storage (modifiable at any time via
                      our{' '}
                      <Link to="/cookies" className="text-blue-400 hover:underline">
                        Cookie Policy
                      </Link>
                      )
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 6. Data Retention */}
          <section id="retention" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4 flex items-center gap-2">
              <Clock size={22} className="text-amber-400 shrink-0" />
              <span>6. Data Retention &amp; Automated Erasure Schedule</span>
            </h2>
            <p className="mb-4 text-sm sm:text-base">
              We adhere strictly to purpose limitation and storage limitation (GDPR Art. 5(1)(e) and
              India DPDP Rules Rule 8). Personal and operational records are never retained
              indefinitely when their specified purpose is fulfilled:
            </p>
            <div className="rounded-xl border border-white/10 bg-gray-900/40 overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-white/10 bg-white/5 text-gray-300">
                    <th className="py-3 px-4 font-semibold">Data Category</th>
                    <th className="py-3 px-4 font-semibold">Retention Period</th>
                    <th className="py-3 px-4 font-semibold">Deletion Mechanism</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-gray-300">
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Click Analytics — Free Plan
                    </td>
                    <td className="py-3 px-4">30 days query window</td>
                    <td className="py-3 px-4">Tier query clamping + automated TTL</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Click Analytics — Pro Plan
                    </td>
                    <td className="py-3 px-4">365 days (1 year)</td>
                    <td className="py-3 px-4">Tier query clamping + automated TTL</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Click Analytics — Business Plan &amp; Platform Ceiling
                    </td>
                    <td className="py-3 px-4">Up to 730 days (24 months max)</td>
                    <td className="py-3 px-4">
                      Automated MongoDB TTL expiry (&le; 24 months, within CNIL 25-month ceiling)
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Daily Rotating Unique-Visitor Salt
                    </td>
                    <td className="py-3 px-4">24 hours (UTC calendar day)</td>
                    <td className="py-3 px-4">Automatic daily rotation &amp; discard</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Redis Rate Limits &amp; IP Jail Records
                    </td>
                    <td className="py-3 px-4">1 minute – 24 hours max</td>
                    <td className="py-3 px-4">Automatic Redis key TTL expiration</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">Active Login Sessions</td>
                    <td className="py-3 px-4">Up to 30 days</td>
                    <td className="py-3 px-4">
                      Immediate deletion on logout/revocation or MongoDB TTL
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Login Security Audit Logs
                    </td>
                    <td className="py-3 px-4">365 days</td>
                    <td className="py-3 px-4">Automated MongoDB TTL deletion</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Account Profile &amp; Shortened Links
                    </td>
                    <td className="py-3 px-4">Duration of active account</td>
                    <td className="py-3 px-4">
                      Deleted on user link removal or verified account deletion request
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Billing &amp; Tax Audit Records
                    </td>
                    <td className="py-3 px-4">Up to 7–8 years (where mandated by law)</td>
                    <td className="py-3 px-4">Statutory tax/accounting retention then purged</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 7. Infrastructure & Sub-Processors */}
          <section id="subprocessors" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4 flex items-center gap-2">
              <Server size={22} className="text-cyan-400 shrink-0" />
              <span>7. Infrastructure, Sub-Processors &amp; International Transfers</span>
            </h2>
            <p className="mb-4 text-sm sm:text-base">
              We share data only with vetted infrastructure and service providers strictly necessary
              to operate Link Snap—never with data brokers or ad networks:
            </p>
            <div className="rounded-xl border border-white/10 bg-gray-900/40 overflow-x-auto mb-4">
              <table className="w-full min-w-[560px] text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-white/10 bg-white/5 text-gray-300">
                    <th className="py-3 px-4 font-semibold">Provider</th>
                    <th className="py-3 px-4 font-semibold">Role in Link Snap</th>
                    <th className="py-3 px-4 font-semibold">Data Scope</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-gray-300">
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">Cloudflare</td>
                    <td className="py-3 px-4">
                      Edge delivery (Pages), DNS, Tunnel, DDoS protection, coarse GeoIP headers,
                      optional Turnstile bot check
                    </td>
                    <td className="py-3 px-4">Transient edge routing &amp; coarse GeoIP</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Oracle Cloud Infrastructure (OCI)
                    </td>
                    <td className="py-3 px-4">
                      Origin Kubernetes hosting (Node.js/Express API, Redis, MongoDB workloads)
                    </td>
                    <td className="py-3 px-4">Application &amp; operational data</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">MongoDB &amp; Redis</td>
                    <td className="py-3 px-4">
                      Primary database persistence, caching, rate limiting &amp; analytics queueing
                    </td>
                    <td className="py-3 px-4">Account, link, session &amp; anonymized analytics</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">Razorpay</td>
                    <td className="py-3 px-4">Payment processing (India / INR / UPI / cards)</td>
                    <td className="py-3 px-4">Checkout &amp; billing metadata (paid users only)</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">Lemon Squeezy</td>
                    <td className="py-3 px-4">
                      Merchant of Record &amp; global subscription billing/tax
                    </td>
                    <td className="py-3 px-4">Checkout &amp; tax metadata (paid users only)</td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">
                      Google Safe Browsing (v5)
                    </td>
                    <td className="py-3 px-4">
                      Real-time No-Storage malware &amp; phishing URL screening
                    </td>
                    <td className="py-3 px-4">
                      4-byte SHA-256 hash prefixes of shortened destination URLs only (zero visitor
                      PII)
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 font-medium text-white">Resend / SMTP</td>
                    <td className="py-3 px-4">
                      Transactional emails (OTP verification, password reset, security notices)
                    </td>
                    <td className="py-3 px-4">Recipient email &amp; transactional message</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="text-sm text-gray-400">
              <strong className="text-gray-200">Cross-Border Transfers &amp; Security:</strong>{' '}
              Because Link Snap operates globally via Cloudflare&apos;s edge network and cloud
              infrastructure, data may be processed outside your country of residence. Where
              applicable (EEA, UK, Switzerland, Quebec), transfers rely on adequacy decisions,
              Standard Contractual Clauses (SCCs), and technical minimization safeguards (TLS/HTTPS
              in transit, zero-trust origin tunnel, bcrypt/SHA-256 hashing, CSRF tokens, strict CSP,
              and optional Device Bound Session Credentials [DBSC]).
            </p>
          </section>

          {/* 8. Your Privacy Rights & Self-Service Controls */}
          <section id="rights" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4 flex items-center gap-2">
              <UserCheck size={22} className="text-blue-400 shrink-0" />
              <span>8. Your Privacy Rights &amp; Self-Service Controls</span>
            </h2>
            <p className="mb-4 text-sm sm:text-base">
              Regardless of where you live, we extend strong privacy rights to all Link Snap users:
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-5">
              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4">
                <h3 className="text-sm font-semibold text-white mb-2">
                  Instant Self-Service Controls
                </h3>
                <ul className="list-disc list-inside space-y-1.5 text-xs sm:text-sm text-gray-300">
                  <li>
                    Edit your profile, update password, or revoke active device sessions in{' '}
                    <Link to="/dashboard/settings" className="text-blue-400 hover:underline">
                      Settings
                    </Link>
                    .
                  </li>
                  <li>
                    Export link-level or account-wide click analytics as CSV in{' '}
                    <Link to="/dashboard/analytics" className="text-blue-400 hover:underline">
                      Analytics
                    </Link>
                    .
                  </li>
                  <li>
                    Delete individual links or disable your public Link-in-Bio profile anytime in{' '}
                    <Link to="/dashboard/bio" className="text-blue-400 hover:underline">
                      Bio Settings
                    </Link>
                    .
                  </li>
                  <li>
                    Manage cookie preferences or verify your GPC/DNT signal on our{' '}
                    <Link to="/cookies" className="text-blue-400 hover:underline">
                      Cookie Policy
                    </Link>{' '}
                    page.
                  </li>
                </ul>
              </div>

              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4">
                <h3 className="text-sm font-semibold text-white mb-2">
                  Data Subject Requests (DSAR)
                </h3>
                <ul className="list-disc list-inside space-y-1.5 text-xs sm:text-sm text-gray-300">
                  <li>
                    <strong className="text-white">Access &amp; Portability:</strong> Request a
                    machine-readable export of personal data we hold about your account.
                  </li>
                  <li>
                    <strong className="text-white">Correction &amp; Erasure:</strong> Request
                    correction of inaccurate fields or full permanent account &amp; link deletion.
                  </li>
                  <li>
                    <strong className="text-white">Withdraw Consent / Object:</strong> Withdraw
                    consent or object to legitimate-interest processing without discrimination.
                  </li>
                  <li>
                    <strong className="text-white">Response SLA:</strong> We verify identity and
                    respond within <strong>30 days</strong> (or shorter statutory deadlines where
                    applicable).
                  </li>
                </ul>
              </div>
            </div>
          </section>

          {/* 9. Regional Compliance Disclosures */}
          <section id="regional" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              9. Jurisdiction-Specific Privacy Disclosures (2025–2027)
            </h2>
            <div className="space-y-4">
              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4 sm:p-5">
                <h3 className="text-base font-semibold text-white mb-1.5">
                  India — Digital Personal Data Protection (DPDP) Act, 2023 &amp; DPDP Rules, 2025
                </h3>
                <p className="text-sm text-gray-300 leading-relaxed">
                  For Data Principals in India, Link Snap acts as a Data Fiduciary and provides this
                  itemized notice (Rule 3) alongside purpose-limited retention and erasure (Rule 8).
                  You have the right to access a summary of personal data processed, request
                  correction or erasure, withdraw consent as easily as it was given (including via
                  registered Consent Managers under Rule 4 once connected), obtain grievance
                  redressal from our Grievance Officer (Rule 9), and{' '}
                  <strong className="text-white">nominate another individual</strong> to exercise
                  your rights in the event of death or incapacity. If your grievance is not resolved
                  satisfactorily, you may escalate a complaint to the{' '}
                  <strong className="text-white">Data Protection Board of India (DPBI)</strong>.
                </p>
              </div>

              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4 sm:p-5">
                <h3 className="text-base font-semibold text-white mb-1.5">
                  European Economic Area (EEA) — GDPR &amp; ePrivacy Directive (CNIL / EDPB)
                </h3>
                <p className="text-sm text-gray-300 leading-relaxed">
                  Link Snap&apos;s cookieless redirect analytics are architected to satisfy strict
                  CNIL/EDPB audience-measurement principles: no terminal storage on redirects,
                  daily-rotating salted hashing preventing cross-day singling out, single-publisher
                  scope, no cross-checking with external profiles, and strict retention caps (&le;
                  24 months). EEA residents retain all rights under GDPR Articles 15–22 and may
                  lodge a complaint with their local EU Data Protection Supervisory Authority.
                </p>
              </div>

              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4 sm:p-5">
                <h3 className="text-base font-semibold text-white mb-1.5">
                  United Kingdom — UK GDPR, PECR &amp; Data (Use and Access) Act 2025 (DUAA)
                </h3>
                <p className="text-sm text-gray-300 leading-relaxed">
                  Consistent with PECR as amended by the UK Data (Use and Access) Act 2025 and ICO
                  Storage &amp; Access Technologies guidance, our first-party statistical analytics
                  are used solely to measure and improve service performance without cross-site
                  tracking or third-party ad sharing, accompanied by transparent disclosures and
                  free, accessible opt-out via browser <code className="text-xs bg-white/10 px-1 rounded">Sec-GPC</code> /{' '}
                  <code className="text-xs bg-white/10 px-1 rounded">DNT</code> signals or our
                  Cookie Policy controls. UK residents may lodge a complaint with the Information
                  Commissioner&apos;s Office (ICO).
                </p>
              </div>

              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4 sm:p-5">
                <h3 className="text-base font-semibold text-white mb-1.5">
                  United States — CCPA/CPRA &amp; State Privacy Laws (CA, CO, TX, VA, CT, OR, NJ, MD, MN, DE, MT, NE, NH &amp; Others)
                </h3>
                <p className="text-sm text-gray-300 leading-relaxed">
                  Link Snap does <strong>not</strong> &ldquo;sell&rdquo; personal information and
                  does <strong>not</strong> &ldquo;share&rdquo; personal information for
                  cross-context behavioral advertising or targeted advertising, nor do we engage in
                  automated profiling that produces legal or similarly significant effects. We
                  automatically detect and honor <strong className="text-white">Global Privacy Control (Sec-GPC: 1)</strong>{' '}
                  signals globally across all U.S. states and worldwide. We will never discriminate
                  against you for exercising your privacy rights, and where applicable you may
                  appeal a denied privacy request by replying to our response email.
                </p>
              </div>

              <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4 sm:p-5">
                <h3 className="text-base font-semibold text-white mb-1.5">
                  Brazil (LGPD), Canada (PIPEDA / Quebec Law 25), Switzerland (nFADP), Japan (APPI) &amp; Australia (Privacy Act)
                </h3>
                <ul className="list-disc list-inside space-y-1.5 text-sm text-gray-300">
                  <li>
                    <strong className="text-white">Brazil (LGPD):</strong> You may request
                    confirmation of processing, access, correction, anonymization/blocking/deletion
                    of unnecessary data, portability, and consent revocation, and petition the ANPD.
                  </li>
                  <li>
                    <strong className="text-white">Canada (PIPEDA) &amp; Quebec (Law 25):</strong>{' '}
                    Non-essential tracking is off by default (privacy-by-default). We disclose
                    cross-border cloud hosting transparently and honor access, rectification, and
                    de-indexation requests.
                  </li>
                  <li>
                    <strong className="text-white">Switzerland (nFADP / RevDSG):</strong> We
                    transparently disclose cross-border infrastructure and do not perform high-risk
                    profiling without explicit consent.
                  </li>
                  <li>
                    <strong className="text-white">Japan (APPI):</strong> Personally Referrable
                    Information (PRI) is never supplied to third parties for linkage to identifiable
                    individuals without prior confirmed consent.
                  </li>
                  <li>
                    <strong className="text-white">Australia (Privacy Act &amp; APPs):</strong>{' '}
                    Collection is strictly limited to what is fair, reasonable, and necessary to
                    deliver Link Snap safely, with Notifiable Data Breaches (NDB) compliance.
                  </li>
                </ul>
              </div>
            </div>
          </section>

          {/* 10. Personal Data Breach Notification */}
          <section id="breach" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4 flex items-center gap-2">
              <AlertTriangle size={22} className="text-amber-400 shrink-0" />
              <span>10. Personal Data Breach Notification</span>
            </h2>
            <p className="text-sm sm:text-base">
              In the unlikely event of a personal data breach affecting your account, we will
              promptly investigate, contain, and remediate the incident, and notify relevant
              supervisory authorities (including the Data Protection Board of India under DPDP
              Rule 7, EU/UK authorities under GDPR Art. 33, and the Australian OAIC where
              applicable) within <strong className="text-white">72 hours</strong> of becoming aware
              where required by law, as well as affected users with clear guidance on protective
              steps.
            </p>
          </section>

          {/* 11. Children's Privacy & Policy Updates */}
          <section className="scroll-mt-36 space-y-6">
            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-white mb-3">
                11. Children&apos;s Privacy
              </h2>
              <p className="text-sm sm:text-base">
                Link Snap is not directed to children under the age of 13 (or under 16 in the
                EEA/UK, or under 18 without verifiable parental/lawful guardian consent under
                India&apos;s DPDP Act). We do not knowingly collect personal data from children
                below these ages. If you believe a child has registered an account in error, please
                contact us immediately so we can erase the data promptly.
              </p>
            </div>

            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-white mb-3">
                12. Changes to This Privacy Policy
              </h2>
              <p className="text-sm sm:text-base">
                We may update this Privacy Policy to reflect architecture improvements or legal
                developments. Material changes will be posted on this page with an updated
                &ldquo;Last updated&rdquo; date and, where significant, communicated via in-app
                notice or email.
              </p>
            </div>
          </section>

          {/* 13. Contact Us & Grievance Officer */}
          <section id="contact" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4 flex items-center gap-2">
              <FileText size={22} className="text-emerald-400 shrink-0" />
              <span>13. Contact Us, Privacy Team &amp; Grievance Officer</span>
            </h2>
            <div className="rounded-2xl bg-gray-900/60 border border-white/10 p-5 sm:p-6 space-y-3 text-sm">
              <p>
                To exercise your data rights (access, export, correction, account deletion,
                withdrawal of consent, or DPDP nomination), or to file a privacy grievance under
                India&apos;s DPDP Rules (Rule 9) or international laws, contact our designated
                Privacy &amp; Grievance Officer:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                <div className="rounded-xl bg-gray-950/70 border border-white/5 p-3.5">
                  <p className="text-xs uppercase tracking-wider text-gray-400 mb-1">
                    Privacy &amp; Grievance Officer
                  </p>
                  <p className="font-semibold text-white mb-1">Link Snap Privacy &amp; Compliance</p>
                  <a
                    href="mailto:privacy@lksnp.qzz.io"
                    className="inline-flex items-center gap-1.5 text-emerald-400 hover:underline break-all"
                  >
                    <Mail size={14} className="shrink-0" />
                    <span>privacy@lksnp.qzz.io</span>
                  </a>
                </div>
                <div className="rounded-xl bg-gray-950/70 border border-white/5 p-3.5">
                  <p className="text-xs uppercase tracking-wider text-gray-400 mb-1">
                    General Support &amp; Abuse Reports
                  </p>
                  <p className="font-semibold text-white mb-1">Link Snap Support Team</p>
                  <a
                    href="mailto:support@lksnp.qzz.io"
                    className="inline-flex items-center gap-1.5 text-blue-400 hover:underline break-all"
                  >
                    <Mail size={14} className="shrink-0" />
                    <span>support@lksnp.qzz.io</span>
                  </a>
                </div>
              </div>
              <p className="text-xs text-gray-400 pt-1">
                Jurisdiction: India · Standard privacy requests are acknowledged promptly and
                resolved within 30 days (or earlier where mandated by local law).
              </p>
            </div>
          </section>
        </div>

        {/* Footer Navigation */}
        <div className="mt-14 pt-8 border-t border-white/10 flex flex-wrap items-center gap-4 text-sm">
          <Link to="/terms" className="text-gray-400 hover:text-white transition-colors">
            Terms of Service
          </Link>
          <span className="text-gray-600">•</span>
          <Link to="/cookies" className="text-gray-400 hover:text-white transition-colors">
            Cookie Policy
          </Link>
          <span className="text-gray-600">•</span>
          <Link to="/pricing" className="text-gray-400 hover:text-white transition-colors">
            Pricing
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

export default PrivacyPage;
