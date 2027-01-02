import { Link } from 'react-router';
import { Helmet } from 'react-helmet-async';
import {
  ArrowLeft,
  Scale,
  Calendar,
  Mail,
  ShieldAlert,
  CreditCard,
  ShieldCheck,
} from 'lucide-react';

const SECTIONS = [
  { id: 'acceptance', label: 'Acceptance' },
  { id: 'service', label: 'Service Scope' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'subscriptions', label: 'Plans & Billing' },
  { id: 'acceptable-use', label: 'Acceptable Use' },
  { id: 'safety', label: 'Link Safety' },
  { id: 'user-content', label: 'User Content & Bio' },
  { id: 'privacy-analytics', label: 'Privacy & Analytics' },
  { id: 'termination', label: 'Termination' },
  { id: 'liability', label: 'Warranties & Liability' },
  { id: 'governing-law', label: 'Governing Law' },
  { id: 'contact', label: 'Contact' },
];

const TermsPage = () => {
  const lastUpdated = 'January 2, 2027';

  return (
    <div className="min-h-screen bg-gray-950 text-white overflow-x-clip">
      <Helmet>
        <title>Terms of Service | Link Snap</title>
        <meta
          name="description"
          content="Link Snap Terms of Service covering URL shortening, Link-in-Bio pages, subscriptions via Razorpay and Lemon Squeezy, Acceptable Use Policy, Safe Browsing link screening, and privacy-first analytics."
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
              <div className="p-2 bg-gradient-to-br from-blue-500 to-purple-600 rounded-lg shrink-0">
                <Scale size={18} />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-bold truncate">Terms of Service</h1>
                <p className="text-xs text-gray-400 hidden sm:block">
                  Platform Rules, Subscriptions &amp; Acceptable Use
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
        {/* Quick Jump Navigation */}
        <nav
          aria-label="Terms of Service sections"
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

        <div className="space-y-10 text-gray-300 leading-relaxed text-sm sm:text-base">
          {/* 1. Acceptance & Eligibility */}
          <section id="acceptance" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              1. Acceptance of Terms &amp; Eligibility
            </h2>
            <p className="mb-3">
              By accessing or using <strong>Link Snap</strong> (&ldquo;Service&rdquo;), including
              our website, APIs, Link-in-Bio pages, QR code generator, and shortened link redirects,
              you agree to be bound by these Terms of Service (&ldquo;Terms&rdquo;), our{' '}
              <Link to="/privacy" className="text-blue-400 hover:underline">
                Privacy Policy
              </Link>
              , and our{' '}
              <Link to="/cookies" className="text-blue-400 hover:underline">
                Cookie Policy
              </Link>
              . If you do not agree, do not use the Service.
            </p>
            <p>
              You must be at least 13 years old (or 16 in the EEA/UK, or 18—or acting with
              verifiable parental/lawful guardian consent—in India under applicable law) and legally
              capable of entering into a binding agreement to create an account.
            </p>
          </section>

          {/* 2. Description of Service */}
          <section id="service" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              2. Description of Service
            </h2>
            <p>
              Link Snap provides URL shortening, custom aliases, QR codes, customizable Link-in-Bio
              profiles (<code className="text-xs bg-white/10 px-1.5 py-0.5 rounded">/u/:username</code>),
              link expiration and activation scheduling, password-protected links, device-based and
              time-based routing, and privacy-first cookieless click analytics. We continuously
              improve the Service and may add, update, or retire features with reasonable notice
              where practical.
            </p>
          </section>

          {/* 3. User Accounts & Security */}
          <section id="accounts" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              3. User Accounts, Usernames &amp; Security
            </h2>
            <ul className="list-disc list-inside space-y-2 ml-2">
              <li>
                You must provide accurate registration details and keep your account email and
                credentials secure. You are responsible for all activity occurring under your
                account.
              </li>
              <li>
                You may review and revoke active device sessions at any time from{' '}
                <Link to="/dashboard/settings" className="text-blue-400 hover:underline">
                  Account Settings
                </Link>
                . Notify us immediately if you suspect unauthorized access.
              </li>
              <li>
                Usernames and custom aliases must not impersonate third parties, infringe trademarks,
                or misuse reserved system words. We reserve the right to reclaim or reassign
                infringing or abusive aliases/usernames.
              </li>
            </ul>
          </section>

          {/* 4. Subscription Plans & Billing */}
          <section id="subscriptions" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4 flex items-center gap-2">
              <CreditCard size={22} className="text-amber-400 shrink-0" />
              <span>4. Subscription Plans, Billing &amp; Fair Usage</span>
            </h2>
            <p className="mb-3">
              Link Snap offers Free and Paid plans (detailed on our{' '}
              <Link to="/pricing" className="text-blue-400 hover:underline">
                Pricing page
              </Link>
              ):
            </p>
            <ul className="list-disc list-inside space-y-2 ml-2 mb-4">
              <li>
                <strong className="text-white">Free Plan:</strong> Basic URL shortening with monthly
                link/click quotas and a 30-day analytics window.
              </li>
              <li>
                <strong className="text-white">Pro Plan:</strong> Higher quotas, custom aliases,
                link expiration, password protection, branded QR styles, Link-in-Bio page, UTM
                builder, device-based and time-based redirects, and 365-day analytics retention.
              </li>
              <li>
                <strong className="text-white">Business Plan (Enterprise / Upcoming):</strong>{' '}
                Expanded click and link capacity, up to 24-month analytics retention, and enterprise
                capabilities as rolled out.
              </li>
            </ul>
            <div className="rounded-xl bg-gray-900/50 border border-white/10 p-4 space-y-2 text-xs sm:text-sm">
              <p>
                <strong className="text-white">Payment Processing:</strong> Paid subscriptions and
                upgrades are billed via <strong className="text-white">Razorpay</strong> (for India
                and supported local payment methods) or{' '}
                <strong className="text-white">Lemon Squeezy</strong> (our Merchant of Record for
                international billing and applicable VAT/GST/sales tax). By completing a purchase,
                you also agree to the applicable payment processor&apos;s terms.
              </p>
              <p>
                <strong className="text-white">Renewals, Grace Periods &amp; Cancellation:</strong>{' '}
                Recurring subscriptions renew automatically unless cancelled prior to the renewal
                date. You retain paid access through the end of your paid billing period. Failed
                renewals may receive a limited grace period before automatic downgrade to the Free
                tier. Promotional or redeem codes are non-transferable and have no cash value.
              </p>
            </div>
          </section>

          {/* 5. Acceptable Use Policy */}
          <section id="acceptable-use" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4 flex items-center gap-2">
              <ShieldAlert size={22} className="text-rose-400 shrink-0" />
              <span>5. Acceptable Use Policy (Prohibited Conduct)</span>
            </h2>
            <p className="mb-3">You may NOT use Link Snap to create, host, or distribute links to:</p>
            <ul className="list-disc list-inside space-y-2 ml-2">
              <li>
                Malware, ransomware, spyware, exploits, credential harvesters, or phishing / social
                engineering sites.
              </li>
              <li>
                Fraudulent schemes, deceptive redirects, unsolicited bulk spam, or link cloaking
                intended to mislead recipients.
              </li>
              <li>
                Illegal content, child sexual abuse material (CSAM), hate speech, harassment,
                doxxing, or non-consensual intimate imagery.
              </li>
              <li>
                Content that infringes intellectual property, privacy, or publicity rights of others.
              </li>
              <li>
                Attempts to bypass rate limits, probe admin endpoints, trigger automated bot floods,
                or disrupt Link Snap&apos;s edge or origin infrastructure.
              </li>
              <li>
                Unauthorized reselling, white-labeling, or commercial redistribution of the Service
                without written permission.
              </li>
            </ul>
          </section>

          {/* 6. Automated Link Safety & Enforcement */}
          <section id="safety" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              6. Automated Safety Screening &amp; Abuse Enforcement
            </h2>
            <p className="mb-3">
              To protect link visitors and maintain network reputation, shortened destination URLs
              may be screened automatically using{' '}
              <strong className="text-white">Google Safe Browsing</strong> and internal anti-abuse
              systems. Links flagged as malware, phishing, or unwanted software may be immediately
              blocked or gated behind a safety warning interstitial without prior notice.
            </p>
            <p>
              Repeated security or rate-limit violations may result in temporary automated IP
              throttling or quarantine, or account suspension. If you believe your account or link
              was restricted in error, you may submit a review appeal through our suspension portal
              or contact{' '}
              <a href="mailto:support@lksnp.qzz.io" className="text-blue-400 hover:underline">
                support@lksnp.qzz.io
              </a>
              .
            </p>
          </section>

          {/* 7. User Content & Link-in-Bio */}
          <section id="user-content" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">
              7. User Content, Link-in-Bio &amp; Intellectual Property
            </h2>
            <p className="mb-3">
              You retain ownership of all destination URLs, titles, bio text, and profile content
              you submit. You grant Link Snap a non-exclusive, worldwide, royalty-free license solely
              to host, display, cache, scan for safety, and route your content to provide the
              Service. You are solely responsible for the legality, safety, and privacy practices of
              the third-party websites your links point to.
            </p>
            <p>
              The Link Snap name, interface design, software, and platform features remain the
              exclusive intellectual property of Link Snap and its licensors.
            </p>
          </section>

          {/* 8. Privacy & Cookieless Analytics Obligations */}
          <section id="privacy-analytics" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4 flex items-center gap-2">
              <ShieldCheck size={22} className="text-emerald-400 shrink-0" />
              <span>8. Privacy-First Analytics &amp; Creator Responsibilities</span>
            </h2>
            <p className="mb-3">
              Link Snap provides privacy-first, cookieless click analytics (storing zero raw visitor
              IPs and honoring <code className="text-xs bg-white/10 px-1 rounded">Sec-GPC</code> /{' '}
              <code className="text-xs bg-white/10 px-1 rounded">DNT</code> signals) as detailed in
              our{' '}
              <Link to="/privacy" className="text-blue-400 hover:underline">
                Privacy Policy
              </Link>
              . As a link creator, you agree:
            </p>
            <ul className="list-disc list-inside space-y-2 ml-2">
              <li>
                Not to embed personally identifiable information (such as emails, phone numbers, or
                government IDs) inside UTM parameters or custom aliases.
              </li>
              <li>
                Not to attempt to re-identify anonymized visitors from aggregate click statistics.
              </li>
              <li>
                To maintain your own legally required privacy disclosures on any destination
                websites you operate.
              </li>
            </ul>
          </section>

          {/* 9. Termination */}
          <section id="termination" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">9. Termination</h2>
            <p>
              You may stop using the Service or request deletion of your account at any time by
              contacting{' '}
              <a href="mailto:privacy@lksnp.qzz.io" className="text-blue-400 hover:underline">
                privacy@lksnp.qzz.io
              </a>
              . We may suspend or terminate accounts immediately for violations of these Terms,
              illegal activity, or threats to platform security; upon termination for abuse, your
              shortened links may be disabled to protect end users.
            </p>
          </section>

          {/* 10. Disclaimers & Limitation of Liability */}
          <section id="liability" className="scroll-mt-36 space-y-6">
            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-white mb-3">
                10. Disclaimer of Warranties
              </h2>
              <p className="text-xs sm:text-sm text-gray-300 leading-relaxed uppercase tracking-wide bg-gray-900/50 border border-white/10 rounded-xl p-4">
                To the maximum extent permitted by applicable law, the Service is provided
                &ldquo;AS IS&rdquo; and &ldquo;AS AVAILABLE&rdquo; without warranties of any kind,
                whether express, implied, or statutory, including implied warranties of
                merchantability, fitness for a particular purpose, non-infringement, or
                uninterrupted availability. We do not endorse or assume responsibility for any
                third-party destination URLs accessed through shortened links.
              </p>
            </div>

            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-white mb-3">
                11. Limitation of Liability &amp; Indemnification
              </h2>
              <p className="mb-3">
                To the maximum extent permitted by law, Link Snap shall not be liable for any
                indirect, incidental, special, consequential, or punitive damages, or loss of
                profits, revenue, or data arising from your use of or inability to use the Service.
                Where our aggregate liability cannot be excluded, it is limited to the greater of
                the fees you paid to Link Snap in the twelve (12) months preceding the claim or INR
                5,000 (or equivalent USD). Nothing in these Terms excludes liability that cannot
                lawfully be limited under mandatory consumer protection laws.
              </p>
              <p>
                You agree to indemnify and hold harmless Link Snap from third-party claims, damages,
                or regulatory penalties arising out of your unlawful use of the Service, your
                shortened destination URLs, or your breach of these Terms.
              </p>
            </div>
          </section>

          {/* 12. Governing Law & Changes */}
          <section id="governing-law" className="scroll-mt-36 space-y-6">
            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-white mb-3">
                12. Governing Law &amp; Statutory Rights
              </h2>
              <p>
                These Terms are governed by and construed in accordance with the laws of{' '}
                <strong className="text-white">India</strong>, without regard to conflict-of-law
                principles. Disputes shall be subject to the exclusive jurisdiction of competent
                courts in India, provided that nothing in this section waives non-waivable statutory
                consumer or data-protection rights granted to you by the mandatory laws of your
                country or state of residence.
              </p>
            </div>

            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-white mb-3">
                13. Changes to These Terms
              </h2>
              <p>
                We may revise these Terms periodically. Material updates will be indicated by an
                updated &ldquo;Last updated&rdquo; date and, where appropriate, an in-app notice or
                email. Continued use of Link Snap after revised Terms take effect constitutes
                acceptance of the updated Terms.
              </p>
            </div>
          </section>

          {/* 14. Contact Us */}
          <section id="contact" className="scroll-mt-36">
            <h2 className="text-xl sm:text-2xl font-bold text-white mb-4">14. Contact Us</h2>
            <p className="mb-3">
              Questions regarding these Terms, billing, abuse reports, or legal notices can be sent
              to:
            </p>
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6 text-sm">
              <a
                href="mailto:support@lksnp.qzz.io"
                className="inline-flex items-center gap-2 text-blue-400 hover:underline break-all"
              >
                <Mail size={16} className="shrink-0" />
                <span>support@lksnp.qzz.io</span>
              </a>
              <a
                href="mailto:privacy@lksnp.qzz.io"
                className="inline-flex items-center gap-2 text-emerald-400 hover:underline break-all"
              >
                <Mail size={16} className="shrink-0" />
                <span>privacy@lksnp.qzz.io (Privacy &amp; Grievance)</span>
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

export default TermsPage;
