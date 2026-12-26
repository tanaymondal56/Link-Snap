import { Suspense, lazy, useEffect } from 'react';
import { Routes, Route, useNavigate, useLocation, Navigate } from 'react-router';
import { HelmetProvider } from 'react-helmet-async';
import { ToastProvider, useToast } from './components/ui/Toast';
import { registerToastHandler } from './utils/toastUtils';
import PublicLayout from './layouts/PublicLayout';
import DashboardLayout from './layouts/DashboardLayout';
import { AuthProvider } from './context/AuthContext';
import { useAuth } from './context/AuthContext';
import ConfirmDialogProvider from './components/ui/ConfirmDialog';
import DialogProvider from './components/ui/DialogProvider';
import ShareModalProvider from './components/ui/ShareModal';
import ExternalLinkProvider from './components/ui/ExternalLinkModal';
import ConnectionErrorModal from './components/ui/ConnectionErrorModal';
import OfflineIndicator from './components/OfflineIndicator';
import { initializeVersion } from './config/version';
import lazyWithRetry from './utils/lazyWithRetry';

// Progressive dynamic import wrapper with retries for resilient PWA route loading
const lazyRetry = (fn) => lazy(() => lazyWithRetry(fn));

// Lazy load components
const AuthModal = lazyRetry(() => import('./components/AuthModal'));
const DevCommandCenter = lazyRetry(() => import('./components/DevCommandCenter'));
const EasterEggs = lazyRetry(() => import('./components/EasterEggs'));
const CommandPalette = lazyRetry(() => import('./components/CommandPalette'));
const PWAUpdatePrompt = lazyRetry(() => import('./components/PWAUpdatePrompt'));
const PostUpdateChoiceModal = lazyRetry(() => import('./components/PostUpdateChoiceModal'));
// Lazy load AdminLayout
const LazyAdminLayout = lazyRetry(() => import('./components/AdminLayout'));
const CookieBanner = lazyRetry(() => import('./components/CookieBanner'));
const isBetaOrLocalHost = () => {
  if (typeof window === 'undefined') return false;
  const h = window.location.hostname.toLowerCase();
  return (
    import.meta.env.DEV ||
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '[::1]' ||
    Boolean(h.match(/^192\.168\.\d{1,3}\.\d{1,3}$/)) ||
    Boolean(h.match(/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/)) ||
    Boolean(h.match(/^172\.(1[6-9]|2[0-9]|3[01])\.\d{1,3}\.\d{1,3}$/)) ||
    h === 'beta.lksnp.qzz.io' ||
    h === 'api-beta.lksnp.qzz.io' ||
    (h.endsWith('.lksnp.qzz.io') && (h.startsWith('beta.') || h.startsWith('api-beta.'))) ||
    (h.endsWith('.pages.dev') && h.includes('beta'))
  );
};

const TesterSandboxModal = isBetaOrLocalHost()
  ? lazyRetry(() => import('./components/TesterSandboxModal'))
  : null;

// Initialize version cache on app load (non-blocking)
initializeVersion();

// Lazy Loaded Pages
const LandingPage = lazyRetry(() => import('./pages/LandingPage'));
const VerifyEmail = lazyRetry(() => import('./pages/VerifyEmail'));
const VerifyOTP = lazyRetry(() => import('./pages/VerifyOTP'));
const ForgotPassword = lazyRetry(() => import('./pages/ForgotPassword'));

// Lazy load mobile-only components (don't bundle in main chunk for desktop)
const InstallPrompt = lazyRetry(() => import('./components/InstallPrompt'));
const MobileBackButton = lazyRetry(() => import('./components/MobileBackButton'));
const ResetPassword = lazyRetry(() => import('./pages/ResetPassword'));
const AccountSuspended = lazyRetry(() => import('./pages/AccountSuspended'));
const Changelog = lazyRetry(() => import('./pages/Changelog'));
const Roadmap = lazyRetry(() => import('./pages/Roadmap'));
const OverviewPage = lazyRetry(() => import('./pages/OverviewPage'));
const UserDashboard = lazyRetry(() => import('./pages/UserDashboard'));
const AnalyticsPage = lazyRetry(() => import('./pages/AnalyticsPage'));
const SettingsPage = lazyRetry(() => import('./pages/SettingsPage'));
const BioSettings = lazyRetry(() => import('./pages/dashboard/BioSettings'));

// New Admin Console Pages
const AdminConsoleLayout = lazyRetry(() => import('./layouts/AdminConsoleLayout'));
const AdminOverview = lazyRetry(() => import('./pages/admin-console/AdminOverview'));
const AdminUsers = lazyRetry(() => import('./pages/admin-console/AdminUsers'));
const AdminLinks = lazyRetry(() => import('./pages/admin-console/AdminLinks'));
const AdminFeedback = lazyRetry(() => import('./pages/admin-console/AdminFeedback'));
const AdminSettings = lazyRetry(() => import('./pages/admin-console/AdminSettings'));
const AdminMonitoring = lazyRetry(() => import('./pages/admin-console/AdminMonitoring'));
const AdminSubscriptions = lazyRetry(() => import('./pages/admin-console/AdminSubscriptions'));
const DeviceManagement = lazyRetry(() => import('./pages/admin-console/DeviceManagement'));
const ChangelogManager = lazyRetry(() => import('./components/admin/ChangelogManager')); // Reusing existing
const PricingPage = lazyRetry(() => import('./pages/PricingPage'));
const RedeemPage = lazyRetry(() => import('./pages/RedeemPage'));

// Legal Pages
const TermsPage = lazyRetry(() => import('./pages/legal/TermsPage'));
const PrivacyPage = lazyRetry(() => import('./pages/legal/PrivacyPage'));
const CookiePage = lazyRetry(() => import('./pages/legal/CookiePage'));

// Easter Egg Pages
const CreditsPage = lazyRetry(() =>
  import('./pages/EasterEggPages').then((m) => ({ default: m.CreditsPage }))
);
const TimelinePage = lazyRetry(() =>
  import('./pages/EasterEggPages').then((m) => ({ default: m.TimelinePage }))
);
const ThanksPage = lazyRetry(() =>
  import('./pages/EasterEggPages').then((m) => ({ default: m.ThanksPage }))
);
const DevNullPage = lazyRetry(() =>
  import('./pages/EasterEggPages').then((m) => ({ default: m.DevNullPage }))
);
const Funny404Page = lazyRetry(() =>
  import('./pages/EasterEggPages').then((m) => ({ default: m.Funny404Page }))
);
const TeapotPage = lazyRetry(() =>
  import('./pages/EasterEggPages').then((m) => ({ default: m.TeapotPage }))
);

// Link-in-Bio Public Profile
const PublicProfile = lazyRetry(() => import('./pages/PublicProfile'));

import { GlobalLoadingFallback as LoadingFallback } from './components/ui/LoadingSpinner';

// Auth Modal wrapper component
const AuthModalWrapper = () => {
  const { authModal, closeAuthModal } = useAuth();

  return (
    <AuthModal isOpen={authModal.isOpen} onClose={closeAuthModal} defaultTab={authModal.tab} />
  );
};

// Redirect old auth routes to home with modal
const AuthRedirect = ({ tab }) => {
  const { openAuthModal, user, loading } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    // Wait for auth to finish loading
    if (loading) return;

    if (user) {
      navigate('/dashboard', { replace: true });
    } else {
      // Navigate first, then open modal after a small delay
      navigate('/', { replace: true });
      // Use setTimeout to ensure navigation completes before opening modal
      setTimeout(() => {
        openAuthModal(tab);
      }, 100);
    }
  }, [user, loading, navigate, openAuthModal, tab]);

  // Show loading while checking auth
  if (loading) {
    return <LoadingFallback />;
  }

  return null;
};

// Component to register global toast handlers
const ToastRegistrar = () => {
  const { addToast, removeToast, dismissAll } = useToast();

  useEffect(() => {
    registerToastHandler(addToast, removeToast, dismissAll);
  }, [addToast, removeToast, dismissAll]);

  return null;
};

// Scroll to top on route pathname changes (BrowserRouter-compatible)
const ScrollToTop = () => {
  const { pathname } = useLocation();

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [pathname]);

  return null;
};

function AppContent() {
  return (
    <>
      <ScrollToTop />

      {/* Register global toast handlers */}
      <ToastRegistrar />

      {/* Global Ctrl+K / Cmd+K Command Palette (authenticated users) */}
      <Suspense fallback={null}>
        <CommandPalette />
      </Suspense>

      {/* Dev Command Center - only in development */}
      {import.meta.env.DEV && (
        <Suspense fallback={null}>
          <DevCommandCenter />
        </Suspense>
      )}

      {/* Easter Eggs - keyboard triggers and effects */}
      <Suspense fallback={null}>
        <EasterEggs />
      </Suspense>

      {/* Handle post-update choice modal */}
      <Suspense fallback={null}>
        <PostUpdateChoiceModal />
      </Suspense>

      <Suspense fallback={<LoadingFallback />}>
        <AuthModalWrapper />
      </Suspense>

      {/* route-shell: static wrapper — page transitions come from the
          View Transitions API; non-VT browsers get instant swaps (parity) */}
      <div className="route-shell">
        <Suspense fallback={<LoadingFallback />}>
          <Routes>
          {/* Public Routes - Landing Page */}
          <Route element={<PublicLayout />}>
            <Route path="/" element={<LandingPage />} />
            <Route path="/verify-email/:token" element={<VerifyEmail />} />
            <Route path="/verify-otp" element={<VerifyOTP />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/reset-password/:token" element={<ResetPassword />} />
            <Route path="/account-suspended" element={<AccountSuspended />} />
            <Route path="/pricing" element={<PricingPage />} />
            <Route path="/redeem" element={<RedeemPage />} />
            <Route path="/redeem/:code" element={<RedeemPage />} />

            {/* Legal Pages */}
            <Route path="/terms" element={<TermsPage />} />
            <Route path="/privacy" element={<PrivacyPage />} />
            <Route path="/cookies" element={<CookiePage />} />
          </Route>

          {/* Changelog Route - Standalone page */}
          <Route path="/changelog" element={<Changelog />} />
          <Route path="/roadmap" element={<Roadmap />} />

          {/* Easter Egg Routes */}
          <Route path="/easter/credits" element={<CreditsPage />} />
          <Route path="/easter/timeline" element={<TimelinePage />} />
          <Route path="/easter/thanks" element={<ThanksPage />} />
          <Route path="/dev/null" element={<DevNullPage />} />
          <Route path="/404" element={<Funny404Page />} />
          <Route path="/teapot" element={<TeapotPage />} />

          {/* Link-in-Bio Public Profile - using /u/ prefix (React Router V6 has issues with @ in paths) */}
          <Route path="/u/:username" element={<PublicProfile />} />

          {/* Dashboard Routes (Protected) */}
          <Route element={<DashboardLayout />}>
            <Route path="/dashboard" element={<Navigate to="/dashboard/overview" replace />} />
            <Route path="/dashboard/overview" element={<OverviewPage />} />
            <Route path="/dashboard/links" element={<UserDashboard />} />
            <Route path="/dashboard/analytics" element={<AnalyticsPage />} />
            <Route path="/dashboard/analytics/:shortId" element={<AnalyticsPage />} />
            <Route path="/dashboard/bio" element={<BioSettings />} />
            <Route path="/dashboard/settings" element={<SettingsPage />} />
          </Route>

          {/* Admin Auth / Biometric Entry Gateway (redirects authenticated admins to /admin-console/overview) */}
          <Route path="/admin/*" element={<LazyAdminLayout />} />

          {/* New Admin Console Routes (Protected by Layout) */}
          <Route path="/admin-console" element={<AdminConsoleLayout />}>
            <Route index element={<Navigate to="/admin-console/overview" replace />} />
            <Route path="overview" element={<AdminOverview />} />
            <Route path="users" element={<AdminUsers />} />
            <Route path="links" element={<AdminLinks />} />
            <Route path="feedback" element={<AdminFeedback />} />
            <Route path="monitoring" element={<AdminMonitoring />} />
            <Route path="subscriptions" element={<AdminSubscriptions />} />
            <Route path="settings" element={<AdminSettings />} />
            <Route path="devices" element={<DeviceManagement />} />
            <Route path="changelog" element={<ChangelogManager />} />
          </Route>

          {/* Redirect old login/register routes to home with modal */}
          <Route path="/login" element={<AuthRedirect tab="login" />} />
          <Route path="/register" element={<AuthRedirect tab="register" />} />

          {/* 404 Route */}
          <Route
            path="*"
            element={
              <div
                className="min-h-screen flex flex-col items-center justify-center bg-gray-950 text-white cursor-pointer group"
                onClick={() => {
                  try {
                    const ctx = new (window.AudioContext || window.webkitAudioContext)();
                    const notes = [300, 280, 260, 200];
                    notes.forEach((freq, i) => {
                      const osc = ctx.createOscillator();
                      const gain = ctx.createGain();
                      osc.connect(gain);
                      gain.connect(ctx.destination);
                      osc.frequency.value = freq;
                      osc.type = 'sawtooth';
                      gain.gain.setValueAtTime(0.2, ctx.currentTime + i * 0.3);
                      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + i * 0.3 + 0.3);
                      osc.start(ctx.currentTime + i * 0.3);
                      osc.stop(ctx.currentTime + i * 0.3 + 0.35);
                    });
                    setTimeout(() => {
                      ctx.close().catch(() => {});
                    }, 1500);
                  } catch {
                    // AudioContext may not be available
                  }
                }}
              >
                <div className="text-8xl mb-4 animate-bounce">😢</div>
                <h1 className="text-6xl font-bold text-gray-600 group-hover:text-red-400 transition-colors">
                  404
                </h1>
                <p className="text-xl text-gray-400 mt-4">Page Not Found</p>
                <p className="text-sm text-gray-600 mt-2 group-hover:text-gray-400 transition-colors">
                  Click for sad trombone 🎺
                </p>
              </div>
            }
          />
        </Routes>
        </Suspense>
      </div>
      </>
   );
}

function App() {
  // Pause CSS animations when tab is hidden to save CPU/battery
  useEffect(() => {
    const syncVisibility = () => {
      document.body.classList.toggle('page-idle', document.hidden);
    };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      document.body.classList.remove('page-idle');
    };
  }, []);

  const hostname = typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '';
  const enablePwaFeatures =
    import.meta.env.DEV ||
    ['linksnap.centralindia.cloudapp.azure.com', 'lksnp.qzz.io', 'beta.lksnp.qzz.io', 'localhost', '127.0.0.1'].includes(hostname) ||
    hostname.endsWith('.lksnp.qzz.io') ||
    hostname.endsWith('.pages.dev');

  return (
    <HelmetProvider>
      <AuthProvider>
        <ToastProvider position="top-right" maxToasts={5}>
          <ConfirmDialogProvider>
            <DialogProvider>
              <ShareModalProvider>
                <ExternalLinkProvider>
                  <OfflineIndicator>
                    <AppContent />
                  </OfflineIndicator>
                  {/* Connection Lost / 502 / Server Down Custom Modal */}
                  <ConnectionErrorModal />
                  {/* PWA Update Prompt - shows when new version is available */}
                  {enablePwaFeatures && (
                    <Suspense fallback={null}>
                      <PWAUpdatePrompt />
                    </Suspense>
                  )}
                  {/* Add to Home Screen Prompt - shows for mobile users (lazy loaded) */}
                  {enablePwaFeatures && (
                    <Suspense fallback={null}>
                      <InstallPrompt />
                    </Suspense>
                  )}
                  {/* Mobile Back Button - shows in PWA mode for navigation (lazy loaded) */}
                  {enablePwaFeatures && (
                    <Suspense fallback={null}>
                      <MobileBackButton />
                    </Suspense>
                  )}
                  {/* GDPR Cookie Consent Banner */}
                  <Suspense fallback={null}>
                    <CookieBanner />
                  </Suspense>
                  {/* Beta Tester Sandbox Modal (Ghost Mode: inert unless beta/local & authorized tester) */}
                  {TesterSandboxModal && (
                    <Suspense fallback={null}>
                      <TesterSandboxModal />
                    </Suspense>
                  )}
                </ExternalLinkProvider>
              </ShareModalProvider>
            </DialogProvider>
          </ConfirmDialogProvider>
        </ToastProvider>
      </AuthProvider>
    </HelmetProvider>
  );
}

export default App;
