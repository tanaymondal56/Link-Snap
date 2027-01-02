import { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router';
import {
  Globe,
  Eye,
  EyeOff,
  Save,
  Loader2,
  Link as LinkIcon,
  Pin,
  PinOff,
  ExternalLink,
  Palette,
  User,
  Share2,
  Copy,
  Check,
  AtSign,
  MessageCircle,
  Mail,
  X,
  RefreshCw,
  Lock,
  Sparkles,
} from 'lucide-react';
import showToast from '../../utils/toastUtils';
import copyToClipboard from '../../utils/clipboard';
import { useShare } from '../../hooks/useShare';
import api from '../../api/axios';
import { useAuth } from '../../context/AuthContext';

// Custom TikTok icon (not available in lucide-react)
const TikTokIcon = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor">
    <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1-.1z" />
  </svg>
);

// Theme options
const THEMES = [
  {
    id: 'default',
    name: 'Default',
    gradient: 'from-slate-900 via-slate-800 to-slate-900',
    accent: 'from-indigo-500 to-purple-500',
  },
  {
    id: 'dark',
    name: 'Dark',
    gradient: 'from-zinc-950 via-neutral-900 to-zinc-950',
    accent: 'from-white/20 to-white/10',
  },
  {
    id: 'midnight',
    name: 'Midnight',
    gradient: 'from-blue-950 via-indigo-950 to-purple-950',
    accent: 'from-blue-500 to-cyan-400',
  },
  {
    id: 'ocean',
    name: 'Ocean',
    gradient: 'from-cyan-900 via-teal-900 to-emerald-900',
    accent: 'from-teal-400 to-emerald-400',
  },
  {
    id: 'forest',
    name: 'Forest',
    gradient: 'from-green-950 via-emerald-950 to-teal-950',
    accent: 'from-green-500 to-emerald-400',
  },
  {
    id: 'sunset',
    name: 'Sunset',
    gradient: 'from-orange-950 via-rose-950 to-pink-950',
    accent: 'from-orange-500 to-pink-500',
  },
];

const SOCIAL_FIELDS = [
  { id: 'twitter', label: 'Twitter/X', icon: AtSign, placeholder: 'username' },
  { id: 'instagram', label: 'Instagram', icon: AtSign, placeholder: 'username' },
  { id: 'tiktok', label: 'TikTok', icon: TikTokIcon, placeholder: '@handle' },
  { id: 'linkedin', label: 'LinkedIn', icon: AtSign, placeholder: 'username' },
  { id: 'youtube', label: 'YouTube', icon: AtSign, placeholder: '@handle' },
  { id: 'github', label: 'GitHub', icon: AtSign, placeholder: 'username' },
  { id: 'discord', label: 'Discord', icon: MessageCircle, placeholder: 'discord.gg/invite' },
  { id: 'email', label: 'Email', icon: Mail, placeholder: 'email@example.com' },
  { id: 'website', label: 'Website', icon: Globe, placeholder: 'yoursite.com' },
];

import { getEffectiveTier } from '../../utils/subscriptionUtils';
import { BioSettingsSkeleton } from '../../components/ui/Skeletons';
import {
  userQueryKey,
  getCachedQuery,
  setCachedQuery,
  registerSoftRefreshHandler,
} from '../../utils/queryCache';

export default function BioSettings() {
  const { user, refreshUser } = useAuth();
  const userId = user?._id || user?.id;
  const bioCacheKey = userQueryKey(userId, 'bio:me');
  const initialCached = getCachedQuery(bioCacheKey, { persist: true })?.data;
  const { share } = useShare();
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [loading, setLoading] = useState(() => !initialCached?.bioPage);
  const [fetchError, setFetchError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [copied, setCopied] = useState(false);
  const [hasChanges, setHasChanges] = useState(false);
  const initialDataRef = useRef(null);
  const fetchAbortRef = useRef(null);

  // Form state
  const [isEnabled, setIsEnabled] = useState(() => initialCached?.bioPage?.isEnabled ?? true);
  const [displayName, setDisplayName] = useState(() => initialCached?.bioPage?.displayName || '');
  const [bio, setBio] = useState(() => initialCached?.bioPage?.bio || '');
  const [theme, setTheme] = useState(() => initialCached?.bioPage?.theme || 'default');
  const [socials, setSocials] = useState(() => initialCached?.bioPage?.socials || {});
  const [pinnedLinks, setPinnedLinks] = useState(
    () => initialCached?.bioPage?.pinnedLinks?.map((l) => l._id) || []
  );
  const [allLinks, setAllLinks] = useState(() => initialCached?.allLinks || []);

  // Seed initialDataRef once from cached bio state outside render
  useEffect(() => {
    if (!initialDataRef.current && initialCached?.bioPage) {
      initialDataRef.current = {
        isEnabled: initialCached.bioPage.isEnabled ?? true,
        displayName: initialCached.bioPage.displayName || '',
        bio: initialCached.bioPage.bio || '',
        theme: initialCached.bioPage.theme || 'default',
        socials: initialCached.bioPage.socials || {},
        pinnedLinks: initialCached.bioPage.pinnedLinks?.map((l) => l._id) || [],
      };
    }
  }, [initialCached]);

  // Tier check - Use effective API-safe tier logic
  const effectiveTier = getEffectiveTier(user);
  const isLocked = effectiveTier === 'free';

  const profileUrl = `${window.location.origin}/u/${user?.username}`;

  // Manual subscription check (avoids continuous background /auth/refresh polling for free users)
  const handleManualRefresh = async () => {
    setCheckingStatus(true);
    await refreshUser(true);
    setTimeout(() => setCheckingStatus(false), 1000);
  };

  // Warn user about unsaved changes
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (hasChanges) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasChanges]);

  // Track changes
  useEffect(() => {
    if (!initialDataRef.current || loading) return;
    const current = JSON.stringify({ isEnabled, displayName, bio, theme, socials, pinnedLinks });
    const initial = JSON.stringify(initialDataRef.current);
    setHasChanges(current !== initial);
  }, [isEnabled, displayName, bio, theme, socials, pinnedLinks, loading]);

  const fetchSettings = useCallback(async (force = false) => {
    // If user is Free tier, don't call API (it will 403)
    if (isLocked) {
      setLoading(false);
      return;
    }

    const cacheKey = userQueryKey(userId, 'bio:me');
    const cached = !force ? getCachedQuery(cacheKey, { persist: true }) : null;
    if (cached?.data?.bioPage && !cached.stale && Date.now() - cached.updatedAt < 20_000) {
      setLoading(false);
      return;
    }

    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    try {
      if (!initialDataRef.current) {
        setLoading(true);
      }
      setFetchError(false);
      const { data } = await api.get('/bio/me', { signal: controller.signal });
      if (cacheKey) {
        setCachedQuery(cacheKey, data, { persist: true });
      }

      const initialEnabled = data.bioPage?.isEnabled ?? true;
      const initialDisplayName = data.bioPage?.displayName || '';
      const initialBio = data.bioPage?.bio || '';
      const initialTheme = data.bioPage?.theme || 'default';
      const initialSocials = data.bioPage?.socials || {};
      const initialPinned = data.bioPage?.pinnedLinks?.map((l) => l._id) || [];

      setIsEnabled(initialEnabled);
      setDisplayName(initialDisplayName);
      setBio(initialBio);
      setTheme(initialTheme);
      setSocials(initialSocials);
      setPinnedLinks(initialPinned);
      setAllLinks(data.allLinks || []);

      // Store initial state for change tracking
      initialDataRef.current = {
        isEnabled: initialEnabled,
        displayName: initialDisplayName,
        bio: initialBio,
        theme: initialTheme,
        socials: initialSocials,
        pinnedLinks: initialPinned,
      };
      setHasChanges(false);
    } catch (err) {
      if (err.name === 'CanceledError' || err.code === 'ERR_CANCELED' || controller.signal.aborted) {
        return;
      }
      if (!navigator.onLine && initialDataRef.current) {
        return;
      }
      setFetchError(true);
      showToast.error('Failed to load settings');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [isLocked, userId]);

  useEffect(() => {
    fetchSettings();
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, [fetchSettings]);

  // Register smooth in-place pull-to-refresh handler
  useEffect(() => {
    if (isLocked) return undefined;
    return registerSoftRefreshHandler(() => fetchSettings(true));
  }, [isLocked, fetchSettings]);

  const handleSave = async () => {
    try {
      setSaving(true);
      // Filter out empty social values before saving
      const filteredSocials = Object.fromEntries(
        Object.entries(socials).filter(([, v]) => v && v.trim())
      );

      await api.put('/bio/me', {
        isEnabled,
        displayName,
        bio,
        theme,
        socials: filteredSocials,
        pinnedLinks,
      });
      showToast.success('Bio page saved!');
      // Update initial state and socials to mark current state as saved
      setSocials(filteredSocials);
      initialDataRef.current = {
        isEnabled,
        displayName,
        bio,
        theme,
        socials: filteredSocials,
        pinnedLinks,
      };
      setHasChanges(false);
      const cacheKey = userQueryKey(userId, 'bio:me');
      if (cacheKey) {
        const pinnedObjects = allLinks.filter((l) => pinnedLinks.includes(l._id));
        setCachedQuery(
          cacheKey,
          {
            bioPage: {
              isEnabled,
              displayName,
              bio,
              theme,
              socials: filteredSocials,
              pinnedLinks: pinnedObjects,
            },
            allLinks,
          },
          { persist: true }
        );
      }
    } catch (error) {
      showToast.error(error.response?.data?.message || 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleVisibility = async () => {
    const prevEnabled = isEnabled;
    const optimisticEnabled = !prevEnabled;
    // Optimistic 0ms toggle with rollback on failure
    setIsEnabled(optimisticEnabled);
    if (initialDataRef.current) {
      initialDataRef.current.isEnabled = optimisticEnabled;
    }

    try {
      setToggling(true);
      const { data } = await api.patch('/bio/me/toggle');
      setIsEnabled(data.isEnabled);
      if (initialDataRef.current) {
        initialDataRef.current.isEnabled = data.isEnabled;
      }
      const cacheKey = userQueryKey(userId, 'bio:me');
      const cached = getCachedQuery(cacheKey, { persist: true })?.data;
      if (cached?.bioPage) {
        setCachedQuery(
          cacheKey,
          { ...cached, bioPage: { ...cached.bioPage, isEnabled: data.isEnabled } },
          { persist: true }
        );
      }
      showToast.success(data.message);
    } catch {
      // Roll back optimistic state
      setIsEnabled(prevEnabled);
      if (initialDataRef.current) {
        initialDataRef.current.isEnabled = prevEnabled;
      }
      showToast.error('Failed to toggle visibility');
    } finally {
      setToggling(false);
    }
  };

  const handleTogglePin = (linkId) => {
    setPinnedLinks((prev) => {
      if (prev.includes(linkId)) {
        return prev.filter((id) => id !== linkId);
      } else {
        // Check tier limits
        const maxLinks = effectiveTier === 'free' ? 10 : 25;
        if (prev.length >= maxLinks) {
          showToast.error(`Maximum ${maxLinks} links allowed`);
          return prev;
        }
        return [...prev, linkId];
      }
    });
  };

  const handleCopyLink = async () => {
    const ok = await copyToClipboard(profileUrl, {
      showToast: true,
      toastMessage: 'Link copied!',
    });
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleSocialChange = (field, value) => {
    setSocials((prev) => ({ ...prev, [field]: value }));
  };

  // Handle keyboard for pinned links
  const handleLinkKeyDown = (e, linkId) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleTogglePin(linkId);
    }
  };

  if (loading) {
    return <BioSettingsSkeleton />;
  }

  if (fetchError && !isLocked) {
    return (
      <div className="flex flex-col items-center justify-center py-20 space-y-4">
        <div className="text-red-400 text-4xl">⚠️</div>
        <p className="text-white font-medium">Failed to load bio settings</p>
        <button
          onClick={() => fetchSettings(true)}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-500 text-white hover:bg-indigo-600 transition"
        >
          <RefreshCw className="w-4 h-4" />
          Retry
        </button>
      </div>
    );
  }

  if (isLocked) {
    return (
      <div className="min-w-0 max-w-full overflow-x-clip py-4 sm:py-10 flex items-center justify-center">
        <div className="w-full max-w-lg rounded-3xl bg-slate-900/95 border border-white/10 p-6 sm:p-8 shadow-2xl relative overflow-hidden">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-500 via-orange-500 to-pink-500" />

          <div className="text-center">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-300 text-xs font-semibold mb-4">
              <Sparkles className="w-3.5 h-3.5" />
              Pro Feature
            </div>

            <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-amber-500 to-orange-600 flex items-center justify-center shadow-lg shadow-amber-500/20">
              <Lock className="w-7 h-7 text-white" />
            </div>

            <h1 className="text-xl sm:text-2xl font-bold text-white mb-2">
              Unlock Your Link-in-Bio Page
            </h1>
            <p className="text-slate-400 text-sm leading-relaxed max-w-sm mx-auto">
              Create a personalized public hub at{' '}
              <span className="text-slate-200 font-mono text-xs bg-white/5 px-1.5 py-0.5 rounded break-all">
                /u/{user?.username || 'you'}
              </span>{' '}
              to share all your important links in one place.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 my-6">
            <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-white/[0.03] border border-white/[0.07]">
              <div className="p-2 rounded-xl bg-indigo-500/15 text-indigo-400 shrink-0">
                <Palette className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-white">Custom Themes</p>
                <p className="text-xs text-slate-400 mt-0.5">6 curated dark & gradient themes</p>
              </div>
            </div>

            <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-white/[0.03] border border-white/[0.07]">
              <div className="p-2 rounded-xl bg-purple-500/15 text-purple-400 shrink-0">
                <Pin className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-white">Up to 25 Pinned Links</p>
                <p className="text-xs text-slate-400 mt-0.5">Showcase your top short links</p>
              </div>
            </div>

            <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-white/[0.03] border border-white/[0.07]">
              <div className="p-2 rounded-xl bg-emerald-500/15 text-emerald-400 shrink-0">
                <Globe className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-white">Social Profiles</p>
                <p className="text-xs text-slate-400 mt-0.5">Connect X, Instagram, YouTube & more</p>
              </div>
            </div>

            <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-white/[0.03] border border-white/[0.07]">
              <div className="p-2 rounded-xl bg-amber-500/15 text-amber-400 shrink-0">
                <Share2 className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-white">QR & Instant Sharing</p>
                <p className="text-xs text-slate-400 mt-0.5">Built-in profile & per-link QR codes</p>
              </div>
            </div>
          </div>

          <div className="flex flex-col items-center gap-3">
            <Link
              to="/pricing"
              className="w-full inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 text-white font-semibold hover:opacity-90 active:scale-[0.99] transition shadow-lg shadow-amber-500/20"
            >
              <Sparkles className="w-5 h-5" />
              Upgrade to Pro
            </Link>

            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={checkingStatus}
              className="inline-flex items-center justify-center gap-1.5 py-2 px-3 text-sm text-slate-400 hover:text-white transition disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? 'animate-spin' : ''}`} />
              {checkingStatus ? 'Checking...' : 'Already upgraded? Check Again'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 relative min-w-0 max-w-full overflow-x-clip">
      <div className="space-y-6 min-w-0">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-w-0">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-white">Link-in-Bio</h1>
            <p className="text-slate-400 text-sm mt-1">Customize your public profile page</p>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 sm:gap-3 w-full sm:w-auto">
            {/* Preview Link */}
            <a
              href={profileUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 px-3 sm:px-4 py-2.5 sm:py-2 rounded-xl bg-white/5 border border-white/10 text-slate-300 hover:bg-white/10 transition text-sm whitespace-nowrap shrink-0"
            >
              <ExternalLink className="w-4 h-4 shrink-0" />
              Preview
            </a>

            {/* Copy Link */}
            <button
              onClick={handleCopyLink}
              className="flex items-center justify-center gap-2 px-3 sm:px-4 py-2.5 sm:py-2 rounded-xl bg-white/5 border border-white/10 text-slate-300 hover:bg-white/10 transition text-sm whitespace-nowrap shrink-0"
            >
              {copied ? <Check className="w-4 h-4 shrink-0" /> : <Copy className="w-4 h-4 shrink-0" />}
              Copy Link
            </button>

            {/* Share Link */}
            <button
              onClick={() =>
                share({
                  title: `${displayName || user?.username || 'Link-Snap'}'s Bio`,
                  text: 'Check out my Link-in-Bio profile!',
                  url: profileUrl,
                })
              }
              className="flex items-center justify-center gap-2 px-3 sm:px-4 py-2.5 sm:py-2 rounded-xl bg-purple-600/30 hover:bg-purple-600/40 border border-purple-500/30 text-purple-200 transition text-sm shadow-sm whitespace-nowrap shrink-0"
            >
              <Share2 className="w-4 h-4 shrink-0" />
              Share
            </button>

            {/* Save Button */}
            <button
              onClick={handleSave}
              disabled={saving}
              className="flex items-center justify-center gap-2 px-4 sm:px-5 py-2.5 sm:py-2 rounded-xl bg-gradient-to-r from-indigo-500 to-purple-500 text-white font-medium hover:opacity-90 transition disabled:opacity-50 relative text-sm whitespace-nowrap shrink-0"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin shrink-0" /> : <Save className="w-4 h-4 shrink-0" />}
              Save
              {hasChanges && !saving && (
                <span
                  className="absolute -top-1 -right-1 w-3 h-3 bg-amber-400 rounded-full shadow-[0_0_6px_rgba(251,191,36,0.9)]"
                  title="Unsaved changes"
                />
              )}
            </button>
          </div>
        </div>

        {/* Visibility Toggle */}
        <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-5">
          <div className="flex items-center justify-between gap-3 min-w-0">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`p-2.5 rounded-xl shrink-0 ${isEnabled ? 'bg-green-500/20' : 'bg-red-500/20'}`}
              >
                {isEnabled ? (
                  <Eye className="w-5 h-5 text-green-400" />
                ) : (
                  <EyeOff className="w-5 h-5 text-red-400" />
                )}
              </div>
              <div>
                <h3 className="font-medium text-white">Profile Visibility</h3>
                <p className="text-sm text-slate-400">
                  {isEnabled ? 'Your profile is public' : 'Your profile is private'}
                </p>
              </div>
            </div>

            <button
              onClick={handleToggleVisibility}
              disabled={toggling}
              aria-pressed={isEnabled}
              aria-label={isEnabled ? 'Disable public profile' : 'Enable public profile'}
              className={`relative w-14 h-7 rounded-full transition-colors shrink-0 ${
                isEnabled ? 'bg-green-500' : 'bg-slate-600'
              } ${toggling ? 'opacity-50' : ''}`}
            >
              {toggling ? (
                <Loader2 className="w-4 h-4 animate-spin absolute top-1.5 left-1/2 -translate-x-1/2 text-white" />
              ) : (
                <span
                  className={`absolute top-0.5 left-0.5 w-6 h-6 bg-white rounded-full transition-transform ${
                    isEnabled ? 'translate-x-7' : ''
                  }`}
                />
              )}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Profile Settings */}
          <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-5 space-y-5">
            <div className="flex items-center gap-2 text-white font-medium">
              <User className="w-5 h-5" />
              Profile Details
            </div>

            <div className="space-y-4">
              <div>
                <span className="block text-sm text-slate-400 mb-1.5">Display Name</span>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder={user?.username || 'Your name'}
                  maxLength={50}
                  className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                />
              </div>

              <div>
                <span className="block text-sm text-slate-400 mb-1.5">
                  Bio <span className="text-slate-600">({bio.length}/160)</span>
                </span>
                <textarea
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Tell the world about yourself..."
                  maxLength={160}
                  rows={3}
                  className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 resize-none"
                />
              </div>
            </div>
          </div>

          {/* Theme Picker */}
          <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-5 space-y-5">
            <div className="flex items-center gap-2 text-white font-medium">
              <Palette className="w-5 h-5" />
              Theme
            </div>

            <div className="grid grid-cols-3 gap-3" role="radiogroup" aria-label="Theme selection">
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTheme(t.id)}
                  aria-label={`${t.name} theme`}
                  aria-pressed={theme === t.id}
                  className={`relative aspect-[4/3] rounded-xl overflow-hidden border-2 transition focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${
                    theme === t.id
                      ? 'border-indigo-500 ring-2 ring-indigo-500/30'
                      : 'border-white/10 hover:border-white/20'
                  }`}
                >
                  <div className={`absolute inset-0 bg-gradient-to-br ${t.gradient}`} />
                  <div
                    className={`absolute bottom-2 left-2 right-2 h-2 rounded-full bg-gradient-to-r ${t.accent}`}
                  />
                  {theme === t.id && (
                    <div className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-indigo-500 flex items-center justify-center">
                      <Check className="w-2.5 h-2.5 text-white" aria-hidden="true" />
                    </div>
                  )}
                </button>
              ))}
            </div>

            <p className="text-xs text-slate-500 text-center">
              Selected: {THEMES.find((t) => t.id === theme)?.name}
            </p>
          </div>
        </div>

        {/* Social Links */}
        <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-5 space-y-5">
          <div className="flex items-center gap-2 text-white font-medium">
            <Share2 className="w-5 h-5" />
            Social Links
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {SOCIAL_FIELDS.map((field) => {
              const Icon = field.icon;
              const hasValue = socials[field.id]?.trim();
              return (
                <div key={field.id} className="relative">
                  <Icon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                  <input
                    type="text"
                    value={socials[field.id] || ''}
                    onChange={(e) => handleSocialChange(field.id, e.target.value)}
                    placeholder={field.placeholder}
                    className={`w-full pl-10 ${hasValue ? 'pr-9' : 'pr-4'} py-2.5 rounded-xl bg-white/5 border border-white/10 text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 text-sm`}
                  />
                  {hasValue && (
                    <button
                      type="button"
                      onClick={() => handleSocialChange(field.id, '')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full hover:bg-white/10 text-slate-400 hover:text-white transition"
                      aria-label={`Clear ${field.label}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Pinned Links */}
        <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-5 space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-white font-medium">
              <LinkIcon className="w-5 h-5" />
              Pinned Links
            </div>
            <span className="text-sm text-slate-400">
              {pinnedLinks.length}/{effectiveTier === 'free' ? 10 : 25} selected
            </span>
          </div>

          {allLinks.length === 0 ? (
            <div className="text-center py-8 text-slate-400">
              <LinkIcon className="w-8 h-8 mx-auto mb-2 opacity-40" />
              <p>No links yet. Create some links first!</p>
            </div>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-2">
              {allLinks.map((link) => {
                const isPinned = pinnedLinks.includes(link._id);
                return (
                  <div
                    key={link._id}
                    role="button"
                    tabIndex={0}
                    aria-label={`${isPinned ? 'Unpin' : 'Pin'} ${link.title || link.shortId}`}
                    aria-pressed={isPinned}
                    className={`flex items-center gap-3 p-3 rounded-xl border transition cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${
                      isPinned
                        ? 'bg-indigo-500/10 border-indigo-500/30'
                        : 'bg-white/5 border-white/10 hover:bg-white/10'
                    }`}
                    onClick={() => handleTogglePin(link._id)}
                    onKeyDown={(e) => handleLinkKeyDown(e, link._id)}
                  >
                    <span
                      className={`p-1.5 rounded-lg transition ${
                        isPinned ? 'bg-indigo-500 text-white' : 'bg-white/10 text-slate-400'
                      }`}
                    >
                      {isPinned ? <Pin className="w-4 h-4" /> : <PinOff className="w-4 h-4" />}
                    </span>

                    <div className="flex-1 min-w-0">
                      <p className="text-white font-medium truncate">
                        {link.title || link.shortId}
                      </p>
                      <p className="text-xs text-slate-500 truncate">{link.originalUrl}</p>
                    </div>

                    <span className="text-xs text-slate-500 shrink-0 whitespace-nowrap">
                      {link.clicks?.toLocaleString() || 0} clicks
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
