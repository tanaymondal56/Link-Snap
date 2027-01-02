import { useState, useEffect, useCallback } from 'react';
import {
  RefreshCw,
  Trash2,
  CheckCircle2,
  AlertCircle,
  HardDrive,
  Smartphone,
  Globe,
  Copy,
  Check,
  Download,
  ChevronDown,
  ChevronUp,
  FlaskConical,
} from 'lucide-react';
import {
  getPWADiagnostics,
  checkForPWAUpdate,
  updateAppServiceWorker,
  forceClearCacheAndRenew,
} from '../../pwa';
import { useConfirm } from '../../context/ConfirmContext';
import showToast from '../../utils/toastUtils';
import copyToClipboard from '../../utils/clipboard';

const formatBytes = (bytes) => {
  if (typeof bytes !== 'number' || Number.isNaN(bytes)) return 'N/A';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const formatBuiltTime = (iso) => {
  if (!iso) return 'Development build';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  let rel = 'just now';
  if (diffSec >= 86400) rel = `${Math.floor(diffSec / 86400)}d ago`;
  else if (diffSec >= 3600) rel = `${Math.floor(diffSec / 3600)}h ago`;
  else if (diffSec >= 60) rel = `${Math.floor(diffSec / 60)}m ago`;
  else if (diffSec >= 5) rel = `${diffSec}s ago`;

  const formatted = d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${formatted} (${rel})`;
};

export default function BetaPwaDiagnosticsPanel() {
  const confirm = useConfirm();
  const [diag, setDiag] = useState(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [showBuckets, setShowBuckets] = useState(false);

  const loadDiagnostics = useCallback(async ({ triggerUpdateCheck = false } = {}) => {
    try {
      if (triggerUpdateCheck) {
        setChecking(true);
        await checkForPWAUpdate(true);
      }
      const snapshot = await getPWADiagnostics();
      setDiag(snapshot);
    } catch (err) {
      console.warn('[PWA Diagnostics] Failed:', err);
    } finally {
      setLoading(false);
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void loadDiagnostics();
    const onStateChange = () => void loadDiagnostics();
    window.addEventListener('pwa-update-state', onStateChange);
    return () => window.removeEventListener('pwa-update-state', onStateChange);
  }, [loadDiagnostics]);

  const handleCopyBuildId = async () => {
    if (!diag?.local?.buildId) return;
    const ok = await copyToClipboard(diag.local.buildId, {
      showToast: true,
      toastMessage: 'Build ID copied',
    });
    if (ok) {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1800);
    }
  };

  const handleApplyUpdate = async () => {
    setApplying(true);
    try {
      await updateAppServiceWorker(true);
    } catch {
      setApplying(false);
      showToast.error('Failed to apply update');
    }
  };

  const handleForceRenew = async () => {
    const ok = await confirm({
      title: 'Force Clear Cache & Renew Everything?',
      message:
        'This will unregister all Service Workers, wipe all Cache Storage buckets, and reload a completely fresh copy from the server. You will stay logged in.',
      variant: 'danger',
      confirmText: 'Clear & Renew',
      cancelText: 'Cancel',
    });
    if (!ok) return;

    setRenewing(true);
    showToast.info('Clearing caches and renewing…');
    await forceClearCacheAndRenew();
  };

  const hasDiff = diag ? !diag.isUpToDate : false;

  return (
    <div className="space-y-6">
      <div className="glass-card rounded-2xl p-5 sm:p-6 border border-white/10 space-y-6">
        {/* Header + Status Badge */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2.5 rounded-xl bg-violet-500/15 border border-violet-500/25 text-violet-300 shrink-0">
              <FlaskConical size={20} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg font-semibold text-white">App Build & Cache Diagnostics</h2>
                <span className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  Beta / Staging Only
                </span>
              </div>
              <p className="text-sm text-gray-400 mt-0.5">
                Compare your running PWA build against the live edge deployment and force-renew caches.
              </p>
            </div>
          </div>

          {!loading && diag && (
            <div
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold border self-start sm:self-auto shrink-0 ${
                hasDiff
                  ? 'bg-violet-500/15 text-violet-200 border-violet-400/30'
                  : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
              }`}
            >
              {hasDiff ? (
                <>
                  <AlertCircle size={14} className="text-violet-300" />
                  New Build Available
                </>
              ) : (
                <>
                  <CheckCircle2 size={14} className="text-emerald-400" />
                  Up to Date
                </>
              )}
            </div>
          )}
        </div>

        {/* Running vs Live Edge Diff Grid */}
        {loading || !diag ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="h-36 rounded-xl bg-white/[0.04] animate-pulse" />
            <div className="h-36 rounded-xl bg-white/[0.04] animate-pulse" />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Local Running Build */}
            <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-400">
                  <Smartphone size={13} className="text-blue-400" />
                  Running Locally
                </span>
                <span className="text-[11px] px-2 py-0.5 rounded-md bg-white/5 text-gray-300 border border-white/10">
                  {diag.local.isStandalone ? 'Installed PWA' : 'Web Browser'}
                </span>
              </div>

              <div className="flex items-center gap-2 min-w-0">
                <code className="text-sm font-mono font-semibold text-white bg-black/40 px-2.5 py-1.5 rounded-lg border border-white/10 truncate flex-1">
                  {diag.local.buildId}
                </code>
                <button
                  type="button"
                  onClick={handleCopyBuildId}
                  aria-label="Copy build ID"
                  className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-gray-300 transition-colors shrink-0"
                >
                  {copiedId ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                </button>
              </div>

              <div className="space-y-1 text-xs text-gray-400">
                <p>
                  <span className="text-gray-500">Built:</span>{' '}
                  <span className="text-gray-200">{formatBuiltTime(diag.local.builtAt)}</span>
                </p>
                <p>
                  <span className="text-gray-500">Service Worker:</span>{' '}
                  <span className="text-gray-200 font-mono">
                    {diag.sw.state}
                    {diag.sw.controlled ? ' (controlling)' : ''}
                  </span>
                </p>
                {diag.sw.scriptUrl && (
                  <p className="truncate" title={diag.sw.scriptUrl}>
                    <span className="text-gray-500">SW Script:</span>{' '}
                    <span className="text-gray-300 font-mono">{diag.sw.scriptUrl}</span>
                  </p>
                )}
              </div>
            </div>

            {/* Live Edge Deployment */}
            <div
              className={`rounded-xl p-4 space-y-3 min-w-0 border ${
                hasDiff
                  ? 'bg-violet-500/10 border-violet-400/35'
                  : 'bg-white/[0.03] border-white/10'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-400">
                  <Globe size={13} className="text-emerald-400" />
                  Live on Edge
                </span>
                <span
                  className={`text-[11px] px-2 py-0.5 rounded-md border font-medium ${
                    !diag.online
                      ? 'bg-red-500/10 text-red-300 border-red-500/30'
                      : !diag.remote
                        ? 'bg-gray-500/10 text-gray-300 border-gray-500/30'
                        : hasDiff
                          ? 'bg-violet-500/20 text-violet-200 border-violet-400/40'
                          : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  }`}
                >
                  {!diag.online
                    ? 'Offline'
                    : !diag.remote
                      ? 'Local Dev'
                      : hasDiff
                        ? 'Differs from Local'
                        : 'Matched ✓'}
                </span>
              </div>

              <code className="block text-sm font-mono font-semibold text-white bg-black/40 px-2.5 py-1.5 rounded-lg border border-white/10 truncate">
                {diag.remote?.buildId || (diag.local.buildId === 'dev' ? 'dev (local Vite)' : 'Unavailable')}
              </code>

              <div className="space-y-1 text-xs text-gray-400">
                <p>
                  <span className="text-gray-500">Deployed:</span>{' '}
                  <span className="text-gray-200">
                    {diag.remote?.builtAt ? formatBuiltTime(diag.remote.builtAt) : '—'}
                  </span>
                </p>
                <p>
                  <span className="text-gray-500">Checked:</span>{' '}
                  <span className="text-gray-200">
                    {new Date(diag.checkedAt).toLocaleTimeString()}
                  </span>
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Cache Storage Inspector */}
        {!loading && diag && (
          <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <HardDrive size={16} className="text-cyan-400 shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-white">Local Cache Storage</p>
                  <p className="text-xs text-gray-400">
                    {diag.caches.buckets.length} cache{diag.caches.buckets.length === 1 ? '' : 's'} ·{' '}
                    {diag.caches.totalFiles} cached files
                    {diag.caches.usageBytes !== null
                      ? ` · ${formatBytes(diag.caches.usageBytes)} used`
                      : ''}
                  </p>
                </div>
              </div>

              {diag.caches.buckets.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowBuckets((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-xs text-gray-300 transition-colors shrink-0"
                >
                  {showBuckets ? 'Hide' : 'Inspect'}
                  {showBuckets ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
              )}
            </div>

            {showBuckets && diag.caches.buckets.length > 0 && (
              <div className="pt-2 border-t border-white/10 space-y-1.5">
                {diag.caches.buckets.map((bucket) => (
                  <div
                    key={bucket.name}
                    className="flex items-center justify-between gap-3 text-xs px-2.5 py-1.5 rounded-lg bg-black/30"
                  >
                    <code className="font-mono text-gray-300 truncate">{bucket.name}</code>
                    <span className="text-gray-400 shrink-0 tabular-nums">
                      {bucket.entries} {bucket.entries === 1 ? 'file' : 'files'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-col sm:flex-row flex-wrap gap-3 pt-2 border-t border-white/10">
          <button
            type="button"
            onClick={() => void loadDiagnostics({ triggerUpdateCheck: true })}
            disabled={checking || applying || renewing}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-white text-sm font-medium transition-colors disabled:opacity-50"
          >
            <RefreshCw size={15} className={checking ? 'animate-spin' : ''} />
            {checking ? 'Checking…' : 'Check for Updates'}
          </button>

          {hasDiff && (
            <button
              type="button"
              onClick={handleApplyUpdate}
              disabled={applying || renewing}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white text-sm font-semibold shadow-lg shadow-violet-600/25 transition-all disabled:opacity-50"
            >
              <Download size={15} className={applying ? 'animate-bounce' : ''} />
              {applying ? 'Applying Update…' : 'Apply New Build'}
            </button>
          )}

          <button
            type="button"
            onClick={handleForceRenew}
            disabled={renewing || applying}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-300 text-sm font-medium transition-colors disabled:opacity-50 sm:ml-auto"
          >
            <Trash2 size={15} />
            {renewing ? 'Clearing & Renewing…' : 'Force Clear Cache & Renew All'}
          </button>
        </div>
      </div>
    </div>
  );
}
