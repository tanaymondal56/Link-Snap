import { useState } from 'react';
import {
  Sparkles,
  Clock,
  TrendingUp,
  TrendingDown,
  Repeat,
  ShieldCheck,
  Smartphone,
  Target,
  ChevronDown,
  ChevronUp,
  Compass,
  Users,
  Activity,
} from 'lucide-react';

const TONE_STYLES = {
  emerald: {
    card: 'border-emerald-500/20 bg-emerald-500/[0.05]',
    iconBg: 'bg-emerald-500/15 text-emerald-300',
    metric: 'text-emerald-200',
  },
  blue: {
    card: 'border-blue-500/20 bg-blue-500/[0.05]',
    iconBg: 'bg-blue-500/15 text-blue-300',
    metric: 'text-blue-200',
  },
  violet: {
    card: 'border-violet-500/20 bg-violet-500/[0.05]',
    iconBg: 'bg-violet-500/15 text-violet-300',
    metric: 'text-violet-200',
  },
  amber: {
    card: 'border-amber-500/20 bg-amber-500/[0.05]',
    iconBg: 'bg-amber-500/15 text-amber-300',
    metric: 'text-amber-200',
  },
  rose: {
    card: 'border-rose-500/20 bg-rose-500/[0.05]',
    iconBg: 'bg-rose-500/15 text-rose-300',
    metric: 'text-rose-200',
  },
};

const CATEGORY_ICONS = {
  timing: Clock,
  velocity: TrendingUp,
  engagement: Repeat,
  traffic: Compass,
  audience: Users,
  concentration: Target,
};

const TREND_BADGES = {
  surging: {
    label: 'Surging',
    cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    Icon: TrendingUp,
  },
  growing: {
    label: 'Growing',
    cls: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
    Icon: TrendingUp,
  },
  steady: {
    label: 'Steady',
    cls: 'bg-white/10 text-gray-300 border-white/15',
    Icon: Activity,
  },
  cooling: {
    label: 'Cooling',
    cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    Icon: TrendingDown,
  },
  new: {
    label: 'New',
    cls: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
    Icon: Sparkles,
  },
};

const BOT_LABELS = {
  social_preview: 'Social Previews',
  search_crawler: 'Search Crawlers',
  monitoring: 'Monitoring',
  scraper_other: 'Other Bots',
};

const AnalyticsInsightsPanel = ({ insights = null, isOverview = true, totalClicks = 0 }) => {
  const [collapsed, setCollapsed] = useState(false);

  if (!insights || typeof insights !== 'object') {
    return null;
  }

  const velocity = insights.velocity || {};
  const engagement = insights.engagement || {};
  const timing = insights.timing || {};
  const audience = insights.audience || {};
  const concentration = isOverview ? insights.concentration || null : null;
  const highlights = Array.isArray(insights.highlights) ? insights.highlights : [];

  const trendMeta = TREND_BADGES[velocity.trendDirection] || TREND_BADGES.steady;
  const TrendIcon = trendMeta.Icon;

  return (
    <section
      aria-label="Automatic analytics insights"
      className="p-4 sm:p-6 rounded-2xl min-w-0 transition-colors duration-300"
      style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-xl bg-gradient-to-br from-blue-500/20 to-purple-500/20 border border-purple-500/25 text-purple-300 shrink-0">
            <Sparkles size={17} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base sm:text-lg font-semibold text-white">
                Smart Insights
              </h2>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider bg-purple-500/15 text-purple-300 border border-purple-500/25">
                Auto Summary
              </span>
            </div>
            <p className="text-xs text-gray-400">
              Automatic takeaways, activity forecasts &amp; audience trends at a glance
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-gray-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 transition-colors shrink-0"
        >
          <span>{collapsed ? 'Show Insights' : 'Hide'}</span>
          {collapsed ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronUp size={14} aria-hidden="true" />}
        </button>
      </div>

      {!collapsed && (
        <div className="mt-5 space-y-5">
          {totalClicks === 0 && highlights.length === 0 ? (
            <div className="px-4 py-5 rounded-xl bg-white/[0.02] border border-dashed border-white/10 text-center text-xs text-gray-400">
              Share your short links to unlock automatic 30-day pace forecasts, best posting
              windows, repeat-click loyalty rates, and audience takeaways.
            </div>
          ) : (
            <>
              {/* Quick-Answer Summary Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {/* Best Time to Share */}
                <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.07] min-w-0">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-gray-400">
                    <Clock size={12} className="text-indigo-400 shrink-0" aria-hidden="true" />
                    <span>Best Time to Share</span>
                  </div>
                  <p className="text-sm font-semibold text-white mt-1 truncate">
                    {timing.bestWindowLabel ||
                      timing.peakHour?.label ||
                      timing.peakDay?.label ||
                      'Needs more clicks'}
                  </p>
                  <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                    {timing.peakTimeOfDay?.label
                      ? `Most active: ${timing.peakTimeOfDay.label} (${timing.peakTimeOfDay.share}%)`
                      : timing.weekdayShare > 0 || timing.weekendShare > 0
                        ? `${timing.weekdayShare}% weekdays · ${timing.weekendShare}% weekends`
                        : 'Calculated in your local timezone'}
                  </p>
                </div>

                {/* 30-Day Pace Forecast */}
                <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.07] min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-[11px] font-medium text-gray-400">
                      <TrendingUp size={12} className="text-blue-400 shrink-0" aria-hidden="true" />
                      <span>30-Day Pace Forecast</span>
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold border ${trendMeta.cls}`}
                    >
                      <TrendIcon size={10} aria-hidden="true" />
                      {trendMeta.label}
                    </span>
                  </div>
                  <p className="text-sm font-semibold text-white font-mono mt-1">
                    ~{Number(velocity.projected30DayClicks || 0).toLocaleString()} clicks
                  </p>
                  <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                    Avg {Number(velocity.avgClicksPerDay || 0).toFixed(1)}/day across{' '}
                    {Number(velocity.activeDaysCount || 0)} active day
                    {Number(velocity.activeDaysCount || 0) === 1 ? '' : 's'}
                  </p>
                </div>

                {/* Repeat & Loyalty OR Traffic Quality Score (for legacy click data) */}
                {engagement.hasVisitorHashData === false ? (
                  <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.07] min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-gray-400">
                      <Activity size={12} className="text-violet-400 shrink-0" aria-hidden="true" />
                      <span>Traffic Quality Score</span>
                    </div>
                    <p className="text-sm font-semibold text-white font-mono mt-1">
                      {Number(engagement.qualityScore ?? 0)}/100 · {engagement.qualityLabel || 'Good'}
                    </p>
                    <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                      Repeat &amp; unique loyalty tracks on new clicks
                    </p>
                  </div>
                ) : (
                  <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.07] min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-gray-400">
                      <Repeat size={12} className="text-violet-400 shrink-0" aria-hidden="true" />
                      <span>Repeat &amp; Loyalty</span>
                    </div>
                    <p className="text-sm font-semibold text-white font-mono mt-1">
                      {Number(engagement.repeatRate || 0)}% repeat ·{' '}
                      {Number(engagement.clicksPerVisitor || 0).toFixed(2)}× / visitor
                    </p>
                    <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                      {Number(engagement.repeatClicks || 0).toLocaleString()} repeat clicks ·{' '}
                      {Number(engagement.uniqueRate || 0)}% unique
                    </p>
                  </div>
                )}

                {/* Human Traffic Quality */}
                <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.07] min-w-0">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-gray-400">
                    <ShieldCheck size={12} className="text-emerald-400 shrink-0" aria-hidden="true" />
                    <span>Human Traffic Quality</span>
                  </div>
                  <p className="text-sm font-semibold text-white font-mono mt-1">
                    {Number(engagement.humanRate ?? 100)}% human
                  </p>
                  <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                    {engagement.topBotCategory
                      ? `Top bot: ${
                          BOT_LABELS[engagement.topBotCategory.category] ||
                          engagement.topBotCategory.category
                        } (${engagement.topBotCategory.share}%)`
                      : `${Number(engagement.botRate || 0)}% automated bot traffic`}
                  </p>
                </div>

                {/* Mobile vs Desktop Split */}
                <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.07] min-w-0">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-gray-400">
                    <Smartphone size={12} className="text-cyan-400 shrink-0" aria-hidden="true" />
                    <span>Device &amp; Reach Split</span>
                  </div>
                  <p className="text-sm font-semibold text-white font-mono mt-1 truncate">
                    {Number(audience.mobileShare || 0)}% Mobile ·{' '}
                    {Number(audience.desktopShare || 0)}% Desktop
                  </p>
                  <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                    {Number(audience.countriesReached || 0)} countr
                    {Number(audience.countriesReached || 0) === 1 ? 'y' : 'ies'}
                    {audience.inAppShare > 0 ? ` · ${audience.inAppShare}% in-app browsers` : ''}
                  </p>
                </div>

                {/* Complete View: Top Link Share OR Individual: Leading Traffic Source */}
                {concentration ? (
                  <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.07] min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-gray-400">
                      <Target size={12} className="text-amber-400 shrink-0" aria-hidden="true" />
                      <span>Top Link Share</span>
                    </div>
                    <p className="text-sm font-semibold text-white font-mono mt-1 truncate">
                      #1 Link: {Number(concentration.top1LinkShare || 0)}% · Top 3:{' '}
                      {Number(concentration.top3LinksShare || 0)}%
                    </p>
                    <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                      {Number(concentration.zeroClickLinksCount || 0)} link
                      {Number(concentration.zeroClickLinksCount || 0) === 1 ? '' : 's'} with 0 clicks
                      in period
                    </p>
                  </div>
                ) : (
                  <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.07] min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-gray-400">
                      <Compass size={12} className="text-amber-400 shrink-0" aria-hidden="true" />
                      <span>Leading Traffic Source</span>
                    </div>
                    <p className="text-sm font-semibold text-white capitalize mt-1 truncate">
                      {audience.topChannel
                        ? `${audience.topChannel.name} (${audience.topChannel.share}%)`
                        : 'Direct'}
                    </p>
                    <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                      {audience.topCountry
                        ? `Top country: ${audience.topCountry.name} (${audience.topCountry.share}%)`
                        : 'Collecting attribution signals'}
                    </p>
                  </div>
                )}
              </div>

              {/* Plain-English Takeaway Cards (Backend Highlights) */}
              {highlights.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                  {highlights.slice(0, 6).map((item, idx) => {
                    const style = TONE_STYLES[item.tone] || TONE_STYLES.blue;
                    const Icon = CATEGORY_ICONS[item.category] || Sparkles;
                    return (
                      <div
                        key={item.id || `${item.category}-${idx}`}
                        className={`p-3.5 rounded-xl border min-w-0 flex items-start gap-3 ${style.card}`}
                      >
                        <div className={`p-2 rounded-lg shrink-0 ${style.iconBg}`}>
                          <Icon size={14} aria-hidden="true" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <p className="text-xs font-semibold text-white truncate">
                              {item.title}
                            </p>
                            {item.metric && (
                              <span
                                className={`text-xs font-mono font-bold shrink-0 ${style.metric}`}
                              >
                                {item.metric}
                              </span>
                            )}
                          </div>
                          {item.detail && (
                            <p className="text-[11px] text-gray-300/90 mt-1 leading-relaxed">
                              {item.detail}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
};

export default AnalyticsInsightsPanel;
