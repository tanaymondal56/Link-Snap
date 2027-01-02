import { useState } from 'react';
import { Link } from 'react-router';
import {
  ShieldCheck,
  CheckCircle2,
  XCircle,
  X,
  ExternalLink,
  Lock,
  Sparkles,
} from 'lucide-react';
import AppDialog from '../ui/AppDialog';

const COLLECTED_ITEMS = [
  'Click timestamps (for trend, hourly & 7×24 activity heatmaps)',
  'Coarse Cloudflare edge GeoIP (Continent, Country, Region, City & Timezone)',
  'Device category, coarse hardware brand, OS, browser & in-app browser family (e.g., Instagram, WhatsApp)',
  'Primary language tag from Accept-Language (e.g., en, hi)',
  'Sanitized referrer domain, traffic channel & entry path (redirect, bio, qr, preview)',
  'Sanitized UTM campaign parameters (source, medium, campaign, term, content)',
  'Coarse bot category (social link preview, search crawler, monitoring)',
  '24-hour rotating salted HMAC hash for anonymous daily unique counts',
];

const NOT_COLLECTED_ITEMS = [
  'No raw visitor IP addresses stored in analytics records',
  'No tracking cookies, localStorage IDs, ETag tracking, or cross-site ad IDs (fbclid/gclid)',
  'No browser, canvas, WebGL, or audio fingerprinting — and never exact device models',
  'No precise GPS coordinates or latitude/longitude',
  'No full referrer URLs, paths, or account/CRM visitor linking',
  'No data selling, ad profiling, or third-party ad-tech sharing',
];

const STANDARDS = [
  'GDPR / ePrivacy (CNIL)',
  'UK DUAA 2025',
  'India DPDP Act & Rules',
  'CCPA / CPRA & Sec-GPC',
  'Brazil LGPD',
  'Quebec Law 25',
];

const PrivacyBadgeModal = ({ retentionDays = null, tier = 'free' }) => {
  const [isOpen, setIsOpen] = useState(false);

  const retentionLabel =
    retentionDays === null || retentionDays === Infinity
      ? 'Up to 24 months max'
      : `${retentionDays}-day window (${String(tier).toUpperCase()} tier)`;

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 transition-colors shrink-0"
      >
        <ShieldCheck size={14} className="text-emerald-400 shrink-0" aria-hidden="true" />
        <span>Privacy-First Analytics</span>
      </button>

      <AppDialog
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        titleId="privacy-badge-modal-title"
        maxWidthClass="max-w-2xl"
      >
        <div
          data-modal-content
          className="relative w-full max-h-[88dvh] overscroll-contain flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-gray-950/95 shadow-2xl"
        >
          {/* Header */}
          <div className="flex items-start justify-between gap-4 p-5 sm:p-6 border-b border-white/10 bg-gradient-to-r from-emerald-500/10 via-transparent to-blue-500/10 shrink-0">
            <div className="flex items-start gap-3 min-w-0">
              <div className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 shrink-0">
                <ShieldCheck size={22} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2
                  id="privacy-badge-modal-title"
                  className="text-lg font-bold text-white leading-snug"
                >
                  Privacy-First Analytics
                </h2>
                <p className="text-xs sm:text-sm text-gray-300 mt-1">
                  Cookieless, anonymous click insights — zero raw IPs, zero tracking cookies, zero
                  cross-site profiling.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Close privacy disclosure"
              className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors shrink-0"
            >
              <X size={18} />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* What IS collected */}
              <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.04] p-4 space-y-3">
                <div className="flex items-center gap-2 text-emerald-300 font-semibold text-sm">
                  <CheckCircle2 size={16} className="shrink-0" aria-hidden="true" />
                  <span>What We Collect</span>
                </div>
                <ul className="space-y-2 text-xs text-gray-300 leading-relaxed">
                  {COLLECTED_ITEMS.map((item) => (
                    <li key={item} className="flex items-start gap-2">
                      <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* What is NEVER collected */}
              <div className="rounded-xl border border-rose-500/20 bg-rose-500/[0.04] p-4 space-y-3">
                <div className="flex items-center gap-2 text-rose-300 font-semibold text-sm">
                  <XCircle size={16} className="shrink-0" aria-hidden="true" />
                  <span>What We NEVER Collect</span>
                </div>
                <ul className="space-y-2 text-xs text-gray-300 leading-relaxed">
                  {NOT_COLLECTED_ITEMS.map((item) => (
                    <li key={item} className="flex items-start gap-2">
                      <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* GPC / DNT & Regulatory Alignment */}
            <div className="rounded-xl border border-blue-500/20 bg-blue-500/[0.06] p-4 space-y-3">
              <div className="flex items-center gap-2 text-blue-300 font-semibold text-sm">
                <Lock size={15} className="shrink-0" aria-hidden="true" />
                <span>GPC / DNT &amp; Global Compliance</span>
              </div>
              <p className="text-xs text-gray-300 leading-relaxed">
                Automatically honors{' '}
                <span className="font-mono text-blue-200">Sec-GPC: 1</span> (Global Privacy Control)
                and <span className="font-mono text-blue-200">DNT: 1</span> signals by omitting
                the daily visitor hash, city, region, timezone, language, and hardware brand —
                keeping only minimal coarse aggregates. Designed for GDPR/ePrivacy (CNIL cookieless
                standards), UK DUAA 2025, India DPDP Act &amp; Rules, CCPA/CPRA, LGPD &amp; Quebec
                Law 25.
              </p>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {STANDARDS.map((std) => (
                  <span
                    key={std}
                    className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-white/5 border border-white/10 text-gray-300"
                  >
                    {std}
                  </span>
                ))}
              </div>
            </div>

            {/* Retention Summary */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-xl bg-white/[0.03] border border-white/10 text-xs">
              <span className="flex items-center gap-2 text-gray-300">
                <Sparkles size={14} className="text-purple-400 shrink-0" aria-hidden="true" />
                <span>Data Retention Policy:</span>
              </span>
              <span className="font-medium text-white">{retentionLabel}</span>
            </div>
          </div>

          {/* Footer Links */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 sm:px-6 py-4 border-t border-white/10 bg-white/[0.02] shrink-0">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <Link
                to="/privacy"
                onClick={() => setIsOpen(false)}
                className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 font-medium transition-colors"
              >
                <span>Privacy Policy</span>
                <ExternalLink size={12} aria-hidden="true" />
              </Link>
              <Link
                to="/cookies"
                onClick={() => setIsOpen(false)}
                className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 font-medium transition-colors"
              >
                <span>Cookie Policy</span>
                <ExternalLink size={12} aria-hidden="true" />
              </Link>
            </div>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-white bg-white/10 hover:bg-white/15 border border-white/10 transition-colors"
            >
              Got it
            </button>
          </div>
        </div>
      </AppDialog>
    </>
  );
};

export default PrivacyBadgeModal;
