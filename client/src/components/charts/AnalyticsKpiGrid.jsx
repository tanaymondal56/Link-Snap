import {
  MousePointerClick,
  Users,
  Bot,
  Link as LinkIcon,
  TrendingUp,
  TrendingDown,
  ShieldCheck,
  Activity,
} from 'lucide-react';

const GrowthBadge = ({ growthPercent, previousPeriodClicks }) => {
  if (typeof growthPercent !== 'number' || Number.isNaN(growthPercent)) {
    return null;
  }

  const isPositive = growthPercent > 0;
  const isNegative = growthPercent < 0;
  const badgeClass = isPositive
    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
    : isNegative
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
      : 'bg-white/5 text-gray-300 border-white/10';

  const formatted = `${isPositive ? '+' : ''}${Math.round(growthPercent * 10) / 10}%`;

  return (
    <span
      title={
        typeof previousPeriodClicks === 'number'
          ? `Previous period: ${previousPeriodClicks.toLocaleString()} clicks`
          : undefined
      }
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border shrink-0 ${badgeClass}`}
    >
      {isPositive && <TrendingUp size={11} aria-hidden="true" />}
      {isNegative && <TrendingDown size={11} aria-hidden="true" />}
      <span>{formatted}</span>
    </span>
  );
};

const AnalyticsKpiGrid = ({
  summary = {},
  isOverview = true,
  excludeBots = false,
  url = null,
  range = '30d',
}) => {
  const totalClicks = Number(summary.totalClicks ?? (url?.clicks || 0));
  const uniqueVisitors = Number(summary.uniqueVisitors ?? 0);
  const hashedClicks = Number(summary.hashedClicks ?? 0);
  const hasVisitorHashData = hashedClicks > 0 || uniqueVisitors > 0;
  const humanClicks = Number(summary.humanClicks ?? totalClicks);
  const botClicks = Number(summary.botClicks ?? 0);
  const privacyRestrictedClicks = Number(summary.privacyRestrictedClicks ?? 0);
  const activeLinksCount = Number(summary.activeLinksCount ?? 0);
  const totalLinksCount = Number(summary.totalLinksCount ?? 0);
  const avgClicksPerLink = Number(summary.avgClicksPerLink ?? 0);
  const growthPercent = summary.growthPercent;
  const previousPeriodClicks = summary.previousPeriodClicks;

  const totalTraffic = humanClicks + botClicks;
  const humanPct = totalTraffic > 0 ? Math.round((humanClicks / totalTraffic) * 100) : 100;
  const uniqueBase = hashedClicks > 0 ? hashedClicks : totalClicks;
  const uniqueRatio = uniqueBase > 0 ? Math.min(100, Math.round((uniqueVisitors / uniqueBase) * 100)) : 0;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 sm:gap-4">
      {/* 1. Total Clicks + Growth Badge */}
      <div
        className="p-4 sm:p-5 rounded-2xl relative overflow-hidden min-w-0 transition-colors duration-300"
        style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
      >
        <div className="flex items-center justify-between gap-2 mb-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-gray-400">
            Total Clicks
          </span>
          <div className="p-2 rounded-lg bg-blue-500/15 text-blue-400 shrink-0">
            <MousePointerClick size={16} aria-hidden="true" />
          </div>
        </div>
        <div className="flex flex-wrap items-baseline gap-2">
          <p className="text-2xl sm:text-3xl font-bold text-white font-mono">
            {totalClicks.toLocaleString()}
          </p>
          <GrowthBadge
            growthPercent={growthPercent}
            previousPeriodClicks={previousPeriodClicks}
          />
        </div>
        <p className="text-xs text-gray-400 mt-1.5 truncate">
          {typeof previousPeriodClicks === 'number'
            ? `vs ${previousPeriodClicks.toLocaleString()} prev. period`
            : range === 'all'
              ? 'Within active retention window'
              : 'No prior period comparison'}
        </p>
      </div>

      {/* 2. Unique Visitors */}
      <div
        className="p-4 sm:p-5 rounded-2xl relative overflow-hidden min-w-0 transition-colors duration-300"
        style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
      >
        <div className="flex items-center justify-between gap-2 mb-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-gray-400">
            Unique Visitors
          </span>
          <div className="p-2 rounded-lg bg-violet-500/15 text-violet-400 shrink-0">
            <Users size={16} aria-hidden="true" />
          </div>
        </div>
        <div className="flex flex-wrap items-baseline gap-2">
          <p className="text-2xl sm:text-3xl font-bold text-white font-mono">
            {!hasVisitorHashData && totalClicks > 0 ? '—' : uniqueVisitors.toLocaleString()}
          </p>
          {hasVisitorHashData && totalClicks > 0 && (
            <span className="text-xs font-mono text-violet-300">{uniqueRatio}% unique</span>
          )}
        </div>
        <p className="text-xs text-gray-400 mt-1.5 flex items-center gap-1 truncate">
          <ShieldCheck size={12} className="text-emerald-400 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {!hasVisitorHashData && totalClicks > 0
              ? 'Starts tracking on new clicks'
              : privacyRestrictedClicks > 0
                ? `Anonymous count · ${privacyRestrictedClicks.toLocaleString()} privacy-limited`
                : 'Anonymous daily count (no cookies)'}
          </span>
        </p>
      </div>

      {/* 3. Human vs Bot Breakdown */}
      <div
        className="p-5 rounded-2xl relative overflow-hidden min-w-0 transition-colors duration-300"
        style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
      >
        <div className="flex items-center justify-between gap-2 mb-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-gray-400">
            Human vs Bot
          </span>
          <div className="p-2 rounded-lg bg-emerald-500/15 text-emerald-400 shrink-0">
            <Bot size={16} aria-hidden="true" />
          </div>
        </div>
        <div className="flex flex-wrap items-baseline gap-2">
          <p className="text-2xl sm:text-3xl font-bold text-white font-mono">
            {humanClicks.toLocaleString()}
          </p>
          <span className="text-xs font-medium text-emerald-300">
            {excludeBots ? 'Bots filtered' : `${humanPct}% human`}
          </span>
        </div>
        <div className="mt-2 space-y-1">
          <div className="h-1.5 rounded-full bg-white/10 overflow-hidden flex">
            <div
              className="h-full bg-emerald-400 transition-all duration-300"
              style={{ width: `${totalTraffic > 0 ? humanPct : 100}%` }}
            />
            {!excludeBots && botClicks > 0 && (
              <div
                className="h-full bg-amber-400 transition-all duration-300"
                style={{ width: `${Math.max(100 - humanPct, 2)}%` }}
              />
            )}
          </div>
          <p className="text-[11px] text-gray-400 truncate">
            {excludeBots
              ? 'Bot traffic excluded from metrics'
              : `${botClicks.toLocaleString()} bot / crawler hit${botClicks === 1 ? '' : 's'}`}
          </p>
        </div>
      </div>

      {/* 4. Active Links & Avg (Overview) OR Lifetime / Engagement (Individual Link) */}
      {isOverview ? (
        <div
          className="p-5 rounded-2xl relative overflow-hidden min-w-0 transition-colors duration-300"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-gray-400">
              Active Links
            </span>
            <div className="p-2 rounded-lg bg-cyan-500/15 text-cyan-400 shrink-0">
              <LinkIcon size={16} aria-hidden="true" />
            </div>
          </div>
          <div className="flex flex-wrap items-baseline gap-2">
            <p className="text-2xl sm:text-3xl font-bold text-white font-mono">
              {activeLinksCount.toLocaleString()}
            </p>
            <span className="text-xs text-gray-400 font-mono">
              / {totalLinksCount.toLocaleString()} total
            </span>
          </div>
          <p className="text-xs text-gray-400 mt-1.5 truncate">
            Avg{' '}
            <span className="text-cyan-300 font-mono font-semibold">
              {Number.isFinite(avgClicksPerLink) ? avgClicksPerLink.toFixed(1) : '0.0'}
            </span>{' '}
            clicks per link
          </p>
        </div>
      ) : (
        <div
          className="p-5 rounded-2xl relative overflow-hidden min-w-0 transition-colors duration-300"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-gray-400">
              Lifetime Clicks
            </span>
            <div className="p-2 rounded-lg bg-cyan-500/15 text-cyan-400 shrink-0">
              <Activity size={16} aria-hidden="true" />
            </div>
          </div>
          <div className="flex flex-wrap items-baseline gap-2">
            <p className="text-2xl sm:text-3xl font-bold text-white font-mono">
              {Number(url?.clicks ?? totalClicks).toLocaleString()}
            </p>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                url?.isActive !== false
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
              }`}
            >
              {url?.isActive !== false ? 'Active' : 'Disabled'}
            </span>
          </div>
          <p className="text-xs text-gray-400 mt-1.5 truncate">
            {url?.passwordHash || url?.isPasswordProtected
              ? 'Password protected link'
              : url?.expiresAt
                ? `Expires ${new Date(url.expiresAt).toLocaleDateString()}`
                : 'All-time link counter'}
          </p>
        </div>
      )}
    </div>
  );
};

export default AnalyticsKpiGrid;
