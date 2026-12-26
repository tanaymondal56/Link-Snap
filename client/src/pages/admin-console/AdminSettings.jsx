import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router';
import {
  Settings,
  Mail,
  Server,
  ShieldCheck,
  Shield,
  Save,
  RefreshCw,
  CheckCircle,
  Eye,
  EyeOff,
  Send,
  FlaskConical,
  UserPlus,
  Trash2,
  Search,
  UserCheck,
  AlertTriangle,
} from 'lucide-react';
import BentoCard from '../../components/admin-console/ui/BentoCard';
import api from '../../api/axios';
import showToast from '../../utils/toastUtils';

import { useAuth } from '../../context/AuthContext';
import { useConfirm } from '../../context/ConfirmContext';

const ADVANCED_FLAGS_KEY = 'ls_admin_advanced_flags';

const readAdvancedFlagsUnlocked = () => {
  try {
    return sessionStorage.getItem(ADVANCED_FLAGS_KEY) === 'true';
  } catch {
    return false;
  }
};

const writeAdvancedFlagsUnlocked = (unlocked) => {
  try {
    if (unlocked) {
      sessionStorage.setItem(ADVANCED_FLAGS_KEY, 'true');
    } else {
      sessionStorage.removeItem(ADVANCED_FLAGS_KEY);
    }
  } catch {
    // Ignore storage errors
  }
};

const AdminSettings = () => {
  const confirm = useConfirm();
  const { isAuthChecking } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState({
    requireEmailVerification: true,
    emailConfigured: false,
    turnstileAnonEnabled: false,
    turnstileSecretConfigured: false,
    turnstileSiteKeyConfigured: false,
  });
  const [showAdvancedFlags, setShowAdvancedFlags] = useState(
    () => searchParams.get('advanced') === '1' || readAdvancedFlagsUnlocked()
  );
  const [togglingTurnstile, setTogglingTurnstile] = useState(false);
  const headerClickTimestampsRef = useRef([]);

  useEffect(() => {
    if (searchParams.get('advanced') === '1') {
      writeAdvancedFlagsUnlocked(true);
      setShowAdvancedFlags(true);
    }
  }, [searchParams]);

  const handleHeaderTitleClick = () => {
    const now = Date.now();
    const recent = headerClickTimestampsRef.current.filter((ts) => now - ts <= 3000);
    recent.push(now);
    headerClickTimestampsRef.current = recent;
    if (recent.length >= 5) {
      headerClickTimestampsRef.current = [];
      writeAdvancedFlagsUnlocked(true);
      if (!showAdvancedFlags) {
        setShowAdvancedFlags(true);
        showToast.info('Hidden / Experimental Flags unlocked');
      }
    }
  };

  const handleHideAdvancedFlags = () => {
    writeAdvancedFlagsUnlocked(false);
    setShowAdvancedFlags(false);
    if (searchParams.has('advanced')) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('advanced');
      setSearchParams(nextParams, { replace: true });
    }
  };

  const handleToggleTurnstile = async () => {
    const currentlyEnabled = Boolean(settings.turnstileAnonEnabled);
    const keysReady = Boolean(
      settings.turnstileSecretConfigured && settings.turnstileSiteKeyConfigured
    );
    if (!currentlyEnabled && !keysReady) {
      showToast.warning(
        'Configure TURNSTILE_SECRET_KEY and TURNSTILE_SITE_KEY on the server before enabling Turnstile.'
      );
      return;
    }

    setTogglingTurnstile(true);
    try {
      const newValue = !currentlyEnabled;
      const { data } = await api.patch('/admin/settings', { turnstileAnonEnabled: newValue });
      setSettings((prev) => ({ ...prev, ...data }));
      showToast.success(`Cloudflare Turnstile ${newValue ? 'enabled' : 'disabled'}`);
    } catch (err) {
      showToast.error(err.response?.data?.message || 'Failed to update Turnstile setting');
    } finally {
      setTogglingTurnstile(false);
    }
  };

  // Email Form State
  const [emailForm, setEmailForm] = useState({
    emailProvider: 'gmail',
    emailUsername: '',
    emailPassword: '',
    smtpHost: '',
    smtpPort: 587,
    smtpSecure: false,
  });
  const [showPassword, setShowPassword] = useState(false);
  const [savingEmail, setSavingEmail] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [testEmailAddress, setTestEmailAddress] = useState('');
  const [togglingVerification, setTogglingVerification] = useState(false);

  // Authorized Beta Testers State
  const [testers, setTesters] = useState([]);
  const [testersLoading, setTestersLoading] = useState(true);
  const [newTesterEmail, setNewTesterEmail] = useState('');
  const [newTesterNotes, setNewTesterNotes] = useState('');
  const [addingTester, setAddingTester] = useState(false);
  const [testerSearch, setTesterSearch] = useState('');
  const [deletingTesterId, setDeletingTesterId] = useState(null);

  const fetchTesters = useCallback(async () => {
    try {
      const { data } = await api.get('/admin/testers');
      setTesters(data.testers || []);
    } catch (err) {
      console.error('Failed to load testers:', err);
      showToast.error(err.response?.data?.message || 'Failed to load authorized testers');
    } finally {
      setTestersLoading(false);
    }
  }, []);

  const handleAddTester = async (e) => {
    e.preventDefault();
    if (!newTesterEmail.trim()) {
      showToast.warning('Please enter a tester email');
      return;
    }
    setAddingTester(true);
    try {
      await api.post('/admin/testers', {
        email: newTesterEmail.trim(),
        notes: newTesterNotes.trim(),
      });
      showToast.success('Beta tester authorized successfully');
      setNewTesterEmail('');
      setNewTesterNotes('');
      fetchTesters();
    } catch (err) {
      showToast.error(err.response?.data?.message || 'Failed to add tester');
    } finally {
      setAddingTester(false);
    }
  };

  const handleRemoveTester = async (id, email) => {
    const confirmed = await confirm({
      title: 'Remove Beta Tester?',
      message: `Are you sure you want to remove ${email} from authorized beta testers?`,
      variant: 'danger',
      confirmText: 'Remove',
      cancelText: 'Cancel',
    });
    if (!confirmed) {
      return;
    }
    setDeletingTesterId(id);
    try {
      await api.delete(`/admin/testers/${id}`);
      showToast.success('Tester removed');
      setTesters((prev) => prev.filter((t) => t._id !== id));
    } catch (err) {
      showToast.error(err.response?.data?.message || 'Failed to remove tester');
    } finally {
      setDeletingTesterId(null);
    }
  };

  const fetchSettings = useCallback(async () => {
    try {
      const { data } = await api.get('/admin/settings');
      setSettings(data);
      if (data.emailUsername) {
        setEmailForm({
          emailProvider: data.emailProvider || 'gmail',
          emailUsername: data.emailUsername || '',
          emailPassword: '', // Don't populate password
          smtpHost: data.smtpHost || '',
          smtpPort: data.smtpPort || 587,
          smtpSecure: data.smtpSecure || false,
        });
      }
    } catch (error) {
      console.error(error);
      showToast.error('Failed to load settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Wait for auth check to complete (ensure token is ready)
    if (isAuthChecking) return;

    fetchSettings();
    fetchTesters();
  }, [isAuthChecking, fetchSettings, fetchTesters]);

  const handleToggleVerification = async () => {
    setTogglingVerification(true);
    try {
      const newValue = !settings.requireEmailVerification;
      const { data } = await api.patch('/admin/settings', { requireEmailVerification: newValue });
      setSettings(data);
      showToast.success(`Email verification ${newValue ? 'enabled' : 'disabled'}`);
    } catch {
      showToast.error('Failed to update settings');
    } finally {
      setTogglingVerification(false);
    }
  };

  const handleSaveEmailConfig = async (e) => {
    e.preventDefault();

    // Validation
    if (!emailForm.emailUsername) {
      showToast.warning('Please enter your email address');
      return;
    }
    if (!settings.emailConfigured && !emailForm.emailPassword) {
      showToast.warning('Please enter your email password or app password');
      return;
    }
    // Validate SMTP fields if custom SMTP is selected
    if (emailForm.emailProvider === 'smtp') {
      if (!emailForm.smtpHost) {
        showToast.warning('Please enter SMTP host');
        return;
      }
      if (!emailForm.smtpPort) {
        showToast.warning('Please enter SMTP port');
        return;
      }
    }

    setSavingEmail(true);
    try {
      const payload = { ...emailForm };
      if (!payload.emailPassword) delete payload.emailPassword; // Don't send empty pass

      await api.put('/admin/settings', payload);
      setSettings((prev) => ({ ...prev, emailConfigured: true }));
      showToast.success('Email configuration saved');
    } catch {
      showToast.error('Failed to save email config');
    } finally {
      setSavingEmail(false);
    }
  };

  const handleTestEmail = async (e) => {
    e.preventDefault();
    if (!testEmailAddress) {
      showToast.warning('Enter an email address to test');
      return;
    }
    setTestingEmail(true);
    try {
      await api.post('/admin/settings/test-email', { email: testEmailAddress });
      showToast.success('Test email sent successfully');
    } catch (error) {
      showToast.error(error.response?.data?.message || 'Failed to send test email');
    } finally {
      setTestingEmail(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-blue-500"></div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1
            onClick={handleHeaderTitleClick}
            className="text-3xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-white to-gray-400 select-none cursor-default"
          >
            System Settings
          </h1>
          <p className="text-gray-400 mt-1">System configuration and preferences</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* System Policies */}
        <BentoCard title="System Policies" icon={ShieldCheck} variant="default">
          <div className="mt-4 space-y-4">
            <div className="flex items-center justify-between p-4 rounded-xl bg-white/5 border border-white/5">
              <div>
                <h3 className="font-medium text-white">Require Email Verification</h3>
                <p className="text-sm text-gray-400">
                  New users must verify email before logging in
                </p>
              </div>
              <button
                onClick={handleToggleVerification}
                disabled={togglingVerification}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-gray-900 disabled:opacity-50 ${
                  settings.requireEmailVerification ? 'bg-blue-600' : 'bg-gray-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.requireEmailVerification ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Safe Browsing Config */}
            <div className="flex items-center justify-between p-4 rounded-xl bg-white/5 border border-white/5">
              <div>
                <h3 className="font-medium text-white">Safe Browsing Integration</h3>
                <p className="text-sm text-gray-400">
                  Check links for malware/phishing (Google API)
                </p>
              </div>
              <button
                onClick={async () => {
                  try {
                    const newValue = !settings.safeBrowsingEnabled;
                    const { data } = await api.patch('/admin/settings', {
                      safeBrowsingEnabled: newValue,
                    });
                    setSettings(data);
                    showToast.success(`Safe Browsing ${newValue ? 'enabled' : 'disabled'}`);
                  } catch {
                    showToast.error('Failed to update settings');
                  }
                }}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-gray-900 ${
                  settings.safeBrowsingEnabled ? 'bg-blue-600' : 'bg-gray-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.safeBrowsingEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {settings.safeBrowsingEnabled && (
              <>
                <div className="flex items-center justify-between p-4 rounded-xl bg-white/5 border border-white/5">
                  <div>
                    <h3 className="font-medium text-white">Auto-Check New Links</h3>
                    <p className="text-sm text-gray-400">Scan immediately upon creation</p>
                  </div>
                  <button
                    onClick={async () => {
                      try {
                        const newValue = !settings.safeBrowsingAutoCheck;
                        const { data } = await api.patch('/admin/settings', {
                          safeBrowsingAutoCheck: newValue,
                        });
                        setSettings(data);
                        showToast.success(`Auto-check ${newValue ? 'enabled' : 'disabled'}`);
                      } catch {
                        showToast.error('Failed to update settings');
                      }
                    }}
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-gray-900 ${
                      settings.safeBrowsingAutoCheck ? 'bg-blue-600' : 'bg-gray-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                        settings.safeBrowsingAutoCheck ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    onClick={async () => {
                      let toastId;
                      try {
                        toastId = showToast.loading('Scanning unchecked links...');
                        const { data } = await api.post('/admin/settings/scan', {
                          type: 'unchecked',
                        });
                        showToast.dismiss(toastId);
                        showToast.success(
                          `Scan complete: Processed ${data.details?.processed || 0} links`
                        );
                      } catch (err) {
                        showToast.dismiss(toastId);
                        console.error(err);
                        showToast.error('Scan failed');
                      }
                    }}
                    className="p-3 bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl text-sm font-medium text-gray-300 transition-colors"
                  >
                    Scan Unchecked
                  </button>
                  <button
                    onClick={async () => {
                      let toastId;
                      try {
                        toastId = showToast.loading('Retrying failed scans...');
                        const { data } = await api.post('/admin/settings/scan', {
                          type: 'pending',
                        });
                        showToast.dismiss(toastId);
                        showToast.success(
                          `Retry complete: Processed ${data.details?.processed || 0} links`
                        );
                      } catch (err) {
                        showToast.dismiss(toastId);
                        console.error(err);
                        showToast.error('Retry failed');
                      }
                    }}
                    className="p-3 bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl text-sm font-medium text-gray-300 transition-colors"
                  >
                    Retry Pending
                  </button>
                </div>
              </>
            )}
            {/* Add more toggles here */}
          </div>
        </BentoCard>

        {/* Hidden / Experimental Flags (revealed via 5 clicks on title in 3s or ?advanced=1) */}
        {showAdvancedFlags && (
          <BentoCard
            title="Hidden / Experimental Flags"
            icon={Shield}
            variant="default"
            className="col-span-1 lg:col-span-2 border-amber-500/20"
          >
            <div className="mt-2 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-gray-400">
                  Unlocked for this browser tab. Toggle experimental security controls below.
                </p>
                <button
                  type="button"
                  onClick={handleHideAdvancedFlags}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/5 hover:bg-white/10 text-gray-300 hover:text-white border border-white/10 transition-colors shrink-0"
                >
                  <EyeOff size={14} />
                  Hide
                </button>
              </div>
              <div className="p-4 rounded-xl bg-white/5 border border-white/10 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <h3 className="font-medium text-white flex items-center gap-2">
                      Cloudflare Turnstile (Anonymous Shortening)
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-500/15 text-amber-300 border border-amber-500/30">
                        Experimental
                      </span>
                    </h3>
                    <p className="text-sm text-gray-400">
                      Require a Cloudflare Turnstile challenge for guest (logged-out) URL shortening on the landing page. Signed-in users are unaffected.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(settings.turnstileAnonEnabled)}
                    onClick={handleToggleTurnstile}
                    disabled={
                      togglingTurnstile ||
                      (!settings.turnstileAnonEnabled &&
                        !(
                          settings.turnstileSecretConfigured &&
                          settings.turnstileSiteKeyConfigured
                        ))
                    }
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-amber-500 focus:ring-offset-2 focus:ring-offset-gray-900 disabled:opacity-40 disabled:cursor-not-allowed ${
                      settings.turnstileAnonEnabled ? 'bg-amber-500' : 'bg-gray-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                        settings.turnstileAnonEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {/* Server Env Key Readiness Badges */}
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/5 text-xs">
                  <span className="text-gray-500 font-medium mr-1">Server Keys:</span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-mono ${
                      settings.turnstileSiteKeyConfigured
                        ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20'
                        : 'bg-red-500/10 text-red-300 border-red-500/20'
                    }`}
                  >
                    {settings.turnstileSiteKeyConfigured ? (
                      <CheckCircle size={12} />
                    ) : (
                      <AlertTriangle size={12} />
                    )}
                    TURNSTILE_SITE_KEY: {settings.turnstileSiteKeyConfigured ? 'Configured' : 'Missing'}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-mono ${
                      settings.turnstileSecretConfigured
                        ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20'
                        : 'bg-red-500/10 text-red-300 border-red-500/20'
                    }`}
                  >
                    {settings.turnstileSecretConfigured ? (
                      <CheckCircle size={12} />
                    ) : (
                      <AlertTriangle size={12} />
                    )}
                    TURNSTILE_SECRET_KEY: {settings.turnstileSecretConfigured ? 'Configured' : 'Missing'}
                  </span>
                </div>

                {!(settings.turnstileSecretConfigured && settings.turnstileSiteKeyConfigured) && (
                  <p className="text-xs text-amber-300/80 flex items-start gap-2 bg-amber-500/10 border border-amber-500/20 rounded-lg p-3">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                    <span>
                      Set both <code className="font-mono text-amber-200">TURNSTILE_SITE_KEY</code> and{' '}
                      <code className="font-mono text-amber-200">TURNSTILE_SECRET_KEY</code> in your server environment / K8s secret before turning this flag ON.
                    </span>
                  </p>
                )}
              </div>
            </div>
          </BentoCard>
        )}

        {/* Email Configuration */}
        <BentoCard title="Email Configuration" icon={Mail} variant="default" className="row-span-2">
          <form onSubmit={handleSaveEmailConfig} className="mt-4 space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="col-span-2">
                <span className="block text-sm font-medium text-gray-400 mb-1">Provider</span>
                <select
                  value={emailForm.emailProvider}
                  onChange={(e) => setEmailForm({ ...emailForm, emailProvider: e.target.value })}
                  className="w-full bg-gray-900/50 border border-white/10 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-blue-500/50"
                >
                  <option value="gmail">Gmail</option>
                  <option value="outlook">Outlook / Hotmail</option>
                  <option value="yahoo">Yahoo Mail</option>
                  <option value="smtp">Custom SMTP</option>
                </select>
                {emailForm.emailProvider === 'gmail' && (
                  <p className="mt-2 text-xs text-gray-500">
                    For Gmail, use an App Password. Enable 2FA and create one at{' '}
                    <a
                      href="https://myaccount.google.com/apppasswords"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-400 hover:underline"
                    >
                      Google Account Settings
                    </a>
                  </p>
                )}
              </div>

              <div className="col-span-2">
                <span className="block text-sm font-medium text-gray-400 mb-1">
                  Email / Username
                </span>
                <input
                  type="text"
                  value={emailForm.emailUsername}
                  onChange={(e) => setEmailForm({ ...emailForm, emailUsername: e.target.value })}
                  className="w-full bg-gray-900/50 border border-white/10 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-blue-500/50"
                />
              </div>

              <div className="col-span-2">
                <span className="block text-sm font-medium text-gray-400 mb-1">
                  Password / App Password
                </span>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={emailForm.emailPassword}
                    onChange={(e) => setEmailForm({ ...emailForm, emailPassword: e.target.value })}
                    placeholder={settings.emailConfigured ? '••••••••' : ''}
                    className="w-full bg-gray-900/50 border border-white/10 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-blue-500/50"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-white"
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>

              {emailForm.emailProvider === 'smtp' && (
                <>
                  <div className="col-span-2 sm:col-span-1">
                    <span className="block text-sm font-medium text-gray-400 mb-1">
                      SMTP Host
                    </span>
                    <input
                      type="text"
                      value={emailForm.smtpHost}
                      onChange={(e) => setEmailForm({ ...emailForm, smtpHost: e.target.value })}
                      className="w-full bg-gray-900/50 border border-white/10 rounded-xl px-4 py-2.5 text-white"
                    />
                  </div>
                  <div className="col-span-2 sm:col-span-1">
                    <span className="block text-sm font-medium text-gray-400 mb-1">Port</span>
                    <input
                      type="number"
                      value={emailForm.smtpPort}
                      onChange={(e) => setEmailForm({ ...emailForm, smtpPort: e.target.value })}
                      className="w-full bg-gray-900/50 border border-white/10 rounded-xl px-4 py-2.5 text-white"
                    />
                  </div>
                </>
              )}
            </div>

            <div className="pt-4 border-t border-white/5 flex justify-end">
              <button
                type="submit"
                disabled={savingEmail}
                className="flex items-center gap-2 px-6 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl transition-all shadow-lg shadow-blue-500/20 font-medium disabled:opacity-50"
              >
                {savingEmail ? (
                  <RefreshCw className="animate-spin" size={18} />
                ) : (
                  <Save size={18} />
                )}
                Save Configuration
              </button>
            </div>
          </form>

          {/* Test Email Section */}
          <div className="mt-8 pt-6 border-t border-white/5">
            <h4 className="text-sm font-medium text-gray-300 mb-4">Test Connection</h4>
            <form onSubmit={handleTestEmail} className="flex gap-3">
              <input
                type="email"
                placeholder="recipient@example.com"
                value={testEmailAddress}
                onChange={(e) => setTestEmailAddress(e.target.value)}
                className="flex-1 bg-gray-900/50 border border-white/10 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-blue-500/50"
              />
              <button
                type="submit"
                disabled={testingEmail || !settings.emailConfigured}
                className="px-4 py-2.5 bg-white/5 hover:bg-white/10 text-white rounded-xl border border-white/10 transition-all disabled:opacity-50 flex items-center gap-2"
              >
                {testingEmail ? (
                  <RefreshCw className="animate-spin" size={18} />
                ) : (
                  <Send size={18} />
                )}
                Send
              </button>
            </form>
          </div>
        </BentoCard>

        {/* Authorized Beta Testers */}
        <BentoCard title="Authorized Beta Testers" icon={FlaskConical} variant="default" className="col-span-1 lg:col-span-2">
          <div className="mt-2 space-y-6">
            <p className="text-sm text-gray-400">
              Manage accounts authorized to unlock the covert beta testing sandbox, mock payment gateway, and rapid expiration features.
            </p>

            {/* Add Tester Form */}
            <form onSubmit={handleAddTester} className="p-4 rounded-2xl bg-white/5 border border-white/10 space-y-4">
              <h4 className="text-sm font-semibold text-white flex items-center gap-2">
                <UserPlus size={16} className="text-blue-400" />
                Authorize New Tester
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  type="email"
                  required
                  placeholder="tester@example.com"
                  value={newTesterEmail}
                  onChange={(e) => setNewTesterEmail(e.target.value)}
                  className="bg-gray-900/60 border border-white/10 rounded-xl px-4 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-blue-500/50 text-sm"
                />
                <input
                  type="text"
                  placeholder="Optional notes (e.g. QA engineer, external)"
                  value={newTesterNotes}
                  onChange={(e) => setNewTesterNotes(e.target.value)}
                  className="bg-gray-900/60 border border-white/10 rounded-xl px-4 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-blue-500/50 text-sm"
                />
                <button
                  type="submit"
                  disabled={addingTester || !newTesterEmail.trim()}
                  className="flex items-center justify-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-sm font-medium transition-all shadow-lg shadow-blue-500/20 disabled:opacity-50"
                >
                  {addingTester ? <RefreshCw className="animate-spin" size={16} /> : <UserCheck size={16} />}
                  Add Tester
                </button>
              </div>
            </form>

            {/* Tester List / Search */}
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
                <div className="relative w-full sm:w-72">
                  <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-500" />
                  <input
                    type="text"
                    placeholder="Search testers..."
                    value={testerSearch}
                    onChange={(e) => setTesterSearch(e.target.value)}
                    className="w-full bg-gray-900/40 border border-white/10 rounded-xl pl-9 pr-4 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500/50"
                  />
                </div>
                <div className="text-xs text-gray-400 font-medium px-3 py-1.5 rounded-lg bg-white/5 border border-white/5 self-end sm:self-auto">
                  {testers.filter(t => !testerSearch || t.email.toLowerCase().includes(testerSearch.toLowerCase()) || (t.notes && t.notes.toLowerCase().includes(testerSearch.toLowerCase()))).length} Authorized Testers
                </div>
              </div>

              {/* Table */}
              <div className="overflow-x-auto rounded-xl border border-white/10 bg-gray-900/30">
                <table className="w-full text-left text-sm text-gray-300">
                  <thead className="bg-white/5 text-xs uppercase text-gray-400 font-semibold border-b border-white/10">
                    <tr>
                      <th className="px-4 py-3">Tester Email</th>
                      <th className="px-4 py-3">Authorized Date</th>
                      <th className="px-4 py-3">Added By</th>
                      <th className="px-4 py-3">Notes</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {testersLoading ? (
                      <tr>
                        <td colSpan={5} className="text-center py-8 text-gray-500">
                          <RefreshCw className="animate-spin inline mr-2" size={18} />
                          Loading testers...
                        </td>
                      </tr>
                    ) : testers.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="text-center py-8 text-gray-500">
                          No authorized testers configured yet. Add an email above to grant testing access.
                        </td>
                      </tr>
                    ) : testers.filter(t => !testerSearch || t.email.toLowerCase().includes(testerSearch.toLowerCase()) || (t.notes && t.notes.toLowerCase().includes(testerSearch.toLowerCase()))).length === 0 ? (
                      <tr>
                        <td colSpan={5} className="text-center py-8 text-gray-500">
                          No authorized testers match &quot;{testerSearch}&quot;.
                        </td>
                      </tr>
                    ) : (
                      testers
                        .filter(t => !testerSearch || t.email.toLowerCase().includes(testerSearch.toLowerCase()) || (t.notes && t.notes.toLowerCase().includes(testerSearch.toLowerCase())))
                        .map((t) => (
                          <tr key={t._id} className="hover:bg-white/[0.02] transition-colors">
                            <td className="px-4 py-3 font-medium text-white flex items-center gap-2">
                              <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-sm shadow-emerald-400/50" />
                              {t.email}
                            </td>
                            <td className="px-4 py-3 text-xs text-gray-400">
                              {new Date(t.createdAt).toLocaleDateString(undefined, {
                                year: 'numeric',
                                month: 'short',
                                day: 'numeric',
                              })}
                            </td>
                            <td className="px-4 py-3 text-xs text-gray-400">
                              {t.addedBy?.email || t.addedBy?.username || 'Admin'}
                            </td>
                            <td className="px-4 py-3 text-xs text-gray-400 max-w-xs truncate">
                              {t.notes || '—'}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <button
                                onClick={() => handleRemoveTester(t._id, t.email)}
                                disabled={deletingTesterId === t._id}
                                className="p-1.5 rounded-lg bg-red-500/10 text-red-400 hover:bg-red-500/20 hover:text-red-300 transition-colors disabled:opacity-50"
                                title="Remove Tester"
                              >
                                {deletingTesterId === t._id ? (
                                  <RefreshCw className="animate-spin" size={15} />
                                ) : (
                                  <Trash2 size={15} />
                                )}
                              </button>
                            </td>
                          </tr>
                        ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </BentoCard>
      </div>
    </div>
  );
};

export default AdminSettings;
