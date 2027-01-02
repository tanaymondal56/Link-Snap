import { useState, useEffect } from 'react';
import { Link } from 'react-router';
import { Cookie, X, ShieldCheck } from 'lucide-react';

const COOKIE_CONSENT_KEY = 'linksnap_cookie_consent';

const hasGpcSignal = () =>
  typeof navigator !== 'undefined' && navigator.globalPrivacyControl === true;

export default function CookieBanner() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let timer;
    try {
      const consent = localStorage.getItem(COOKIE_CONSENT_KEY);
      if (!consent) {
        // Automatically honor Global Privacy Control (Sec-GPC) without nagging
        if (hasGpcSignal()) {
          localStorage.setItem(COOKIE_CONSENT_KEY, 'essential');
          return;
        }
        // Small delay so it doesn't abruptly pop during initial page render
        timer = setTimeout(() => setVisible(true), 1200);
      }
    } catch {
      // Ignore localStorage errors in private browsing
    }

    const handleConsentUpdated = (event) => {
      const mode = event?.detail?.mode;
      if (mode === null && !hasGpcSignal()) {
        setVisible(true);
      } else if (mode) {
        setVisible(false);
      }
    };

    window.addEventListener('linksnap:cookie-consent-updated', handleConsentUpdated);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('linksnap:cookie-consent-updated', handleConsentUpdated);
    };
  }, []);

  const handleChoice = (type = 'essential') => {
    try {
      localStorage.setItem(COOKIE_CONSENT_KEY, type);
      window.dispatchEvent(
        new CustomEvent('linksnap:cookie-consent-updated', { detail: { mode: type } })
      );
    } catch {
      // Ignore storage errors
    }
    setVisible(false);
  };

  if (!visible) return null;

  return (
    <aside
      aria-label="Cookie and storage notice"
      className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-50 animate-in fade-in slide-in-from-bottom-5 duration-300"
    >
      <div className="bg-gray-900/95 border border-purple-500/20 rounded-2xl p-4 shadow-2xl backdrop-blur-xl text-white">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-xl bg-purple-500/10 text-purple-400 shrink-0 mt-0.5">
            <Cookie size={20} />
          </div>
          <div className="flex-1 min-w-0 text-xs text-gray-300 leading-relaxed">
            <p className="font-semibold text-sm text-white mb-1 flex items-center gap-1.5">
              <span>Privacy-first cookies &amp; storage</span>
              <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
            </p>
            <p>
              We use strictly necessary cookies for login security and CSRF protection—zero tracking
              or ad cookies. Link analytics are 100% cookieless and honor Global Privacy Control
              (GPC). See our{' '}
              <Link to="/cookies" className="text-purple-400 hover:text-purple-300 underline font-medium">
                Cookie Policy
              </Link>{' '}
              and{' '}
              <Link to="/privacy" className="text-purple-400 hover:text-purple-300 underline font-medium">
                Privacy Policy
              </Link>
              .
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleChoice('essential')}
            className="text-gray-400 hover:text-white transition-colors p-1 rounded-lg hover:bg-white/5 shrink-0 cursor-pointer"
            aria-label="Use essential cookies only and close notice"
          >
            <X size={16} />
          </button>
        </div>

        <div className="mt-3.5 flex items-center justify-end gap-2 text-xs">
          <button
            type="button"
            onClick={() => handleChoice('essential')}
            className="px-3 py-1.5 rounded-lg border border-gray-700 hover:border-gray-500 text-gray-200 hover:text-white transition-colors font-medium cursor-pointer"
          >
            Essential Only
          </button>
          <button
            type="button"
            onClick={() => handleChoice('all')}
            className="px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-medium shadow-md shadow-purple-900/30 transition-all cursor-pointer"
          >
            Accept Functional
          </button>
        </div>
      </div>
    </aside>
  );
}
