import {
  Smartphone,
  Monitor,
  Tablet,
  Cpu,
  Globe,
  Bot,
  MessageSquare,
  Languages,
  ShieldCheck,
  Search,
  Share2,
  Activity,
  Terminal,
  Zap,
} from 'lucide-react';

const PROTOCOL_LABELS = {
  'HTTP/3': 'HTTP/3 (QUIC)',
  'HTTP/2': 'HTTP/2',
  'HTTP/1.1': 'HTTP/1.1',
};

const extractSafeLabel = (val) => {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed && trimmed !== '[object Object]' ? trimmed : null;
  }
  return null;
};

const IN_APP_META = {
  instagram: { label: 'Instagram', color: 'from-pink-500 to-rose-500' },
  tiktok: { label: 'TikTok', color: 'from-cyan-400 to-pink-500' },
  whatsapp: { label: 'WhatsApp', color: 'from-emerald-500 to-green-400' },
  facebook: { label: 'Facebook', color: 'from-blue-600 to-blue-400' },
  linkedin: { label: 'LinkedIn', color: 'from-sky-500 to-blue-500' },
  telegram: { label: 'Telegram', color: 'from-sky-400 to-cyan-400' },
  x: { label: 'X / Twitter', color: 'from-slate-300 to-slate-500' },
  snapchat: { label: 'Snapchat', color: 'from-yellow-400 to-amber-400' },
  reddit: { label: 'Reddit', color: 'from-orange-500 to-red-500' },
  line: { label: 'LINE', color: 'from-green-500 to-emerald-400' },
  wechat: { label: 'WeChat', color: 'from-emerald-500 to-teal-400' },
  standalone: { label: 'Standalone Browser', color: 'from-indigo-500 to-blue-500' },
};

const BOT_CATEGORY_META = {
  social_preview: {
    label: 'Social Link Previews',
    desc: 'WhatsApp, Slack, Discord, X & iMessage fetching Open Graph cards',
    color: 'from-violet-500 to-fuchsia-500',
    Icon: Share2,
  },
  search_crawler: {
    label: 'Search Crawlers',
    desc: 'Googlebot, Bingbot & search engine indexers',
    color: 'from-blue-500 to-cyan-400',
    Icon: Search,
  },
  monitoring: {
    label: 'Uptime & Security Monitors',
    desc: 'Link checkers, uptime probes & safety scanners',
    color: 'from-emerald-500 to-teal-400',
    Icon: Activity,
  },
  scraper_other: {
    label: 'Other Automated Traffic',
    desc: 'Headless scripts, feed readers & generic bots',
    color: 'from-amber-500 to-orange-500',
    Icon: Terminal,
  },
};

const ShareBarList = ({
  items = [],
  emptyText,
  gradient = 'from-blue-500 to-purple-500',
  labelFormatter,
}) => {
  const list = Array.isArray(items) ? items : [];
  const fallbackTotal = list.reduce((sum, entry) => sum + Number(entry.count || 0), 0);

  if (list.length === 0) {
    return <p className="text-xs text-gray-500 py-6 text-center">{emptyText}</p>;
  }

  return (
    <div className="space-y-3">
      {list.slice(0, 8).map((entry, idx) => {
        const raw = extractSafeLabel(entry?._id) || extractSafeLabel(entry?.name) || 'Unknown';
        const label = labelFormatter ? labelFormatter(raw) : raw || 'Unknown';
        const count = Number(entry.count || 0);
        const share =
          typeof entry.share === 'number'
            ? entry.share
            : fallbackTotal > 0
              ? Math.round((count / fallbackTotal) * 1000) / 10
              : 0;
        const barGradient =
          typeof gradient === 'function' ? gradient(raw) : gradient;

        return (
          <div key={`${raw}-${idx}`} className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-gray-200 font-medium truncate">{label}</span>
              <span className="text-gray-400 font-mono shrink-0">
                {count.toLocaleString()} ({share}%)
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-white/5 overflow-hidden">
              <div
                className={`h-full rounded-full bg-gradient-to-r ${barGradient} transition-all duration-300`}
                style={{ width: `${Math.max(share, count > 0 ? 2 : 0)}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

const TechBotsSection = ({
  clicksByDevice = [],
  clicksByDeviceVendor = [],
  clicksByOS = [],
  clicksByBrowser = [],
  clicksByInAppBrowser = [],
  clicksByProtocol = [],
  clicksByLanguage = [],
  clicksByBotCategory = [],
  audience = null,
  engagement = null,
  excludeBots = false,
}) => {
  const mobileShare = Number(audience?.mobileShare ?? 0);
  const desktopShare = Number(audience?.desktopShare ?? 0);
  const tabletShare = Number(audience?.tabletShare ?? 0);
  const inAppShare = Number(audience?.inAppShare ?? 0);
  const hasDeviceSplit = mobileShare + desktopShare + tabletShare > 0;

  const botCategories = Array.isArray(clicksByBotCategory) ? clicksByBotCategory : [];
  const totalBotCategoryHits = botCategories.reduce((s, item) => s + Number(item.count || 0), 0);

  return (
    <div className="space-y-6 min-w-0">
      {/* Device Split Executive Bar */}
      <div
        className="p-5 sm:p-6 rounded-2xl min-w-0 space-y-4"
        style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-purple-500/15 text-purple-400 shrink-0">
              <Smartphone size={18} aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-white">Device Category Split</h3>
              <p className="text-xs text-gray-400">Mobile vs Desktop vs Tablet share</p>
            </div>
          </div>
          {inAppShare > 0 && (
            <span className="px-2.5 py-1 rounded-lg text-xs font-medium bg-pink-500/15 border border-pink-500/25 text-pink-300">
              {inAppShare}% opened inside social/messaging apps
            </span>
          )}
        </div>

        {hasDeviceSplit ? (
          <div className="space-y-3">
            <div className="h-3 rounded-full bg-white/10 overflow-hidden flex">
              {mobileShare > 0 && (
                <div
                  className="h-full bg-gradient-to-r from-blue-500 to-cyan-400"
                  style={{ width: `${mobileShare}%` }}
                  title={`Mobile: ${mobileShare}%`}
                />
              )}
              {desktopShare > 0 && (
                <div
                  className="h-full bg-gradient-to-r from-purple-500 to-violet-400"
                  style={{ width: `${desktopShare}%` }}
                  title={`Desktop: ${desktopShare}%`}
                />
              )}
              {tabletShare > 0 && (
                <div
                  className="h-full bg-gradient-to-r from-emerald-500 to-teal-400"
                  style={{ width: `${tabletShare}%` }}
                  title={`Tablet: ${tabletShare}%`}
                />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs text-gray-300">
              <span className="inline-flex items-center gap-1.5">
                <Smartphone size={13} className="text-blue-400" aria-hidden="true" />
                Mobile <strong className="font-mono text-white">{mobileShare}%</strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Monitor size={13} className="text-purple-400" aria-hidden="true" />
                Desktop <strong className="font-mono text-white">{desktopShare}%</strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Tablet size={13} className="text-emerald-400" aria-hidden="true" />
                Tablet <strong className="font-mono text-white">{tabletShare}%</strong>
              </span>
            </div>
          </div>
        ) : (
          <ShareBarList
            items={clicksByDevice}
            emptyText="No device category data recorded in this period yet."
          />
        )}
      </div>

      {/* Hardware Brands + In-App Browsers */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 min-w-0">
        {/* Hardware Brands (deviceVendor) */}
        <div
          className="p-5 sm:p-6 rounded-2xl min-w-0 space-y-4"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="p-2 rounded-lg bg-cyan-500/15 text-cyan-400 shrink-0">
                <Cpu size={18} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-white truncate">Hardware Brands</h3>
                <p className="text-xs text-gray-400">Top device manufacturers (anonymous)</p>
              </div>
            </div>
            <span
              title="Automatically omitted when visitors enable browser privacy signals (Sec-GPC / DNT)"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 shrink-0"
            >
              <ShieldCheck size={11} aria-hidden="true" />
              Privacy-Safe
            </span>
          </div>

          <ShareBarList
            items={clicksByDeviceVendor}
            emptyText="Device brand data appears as new clicks arrive."
            gradient="from-cyan-500 to-blue-500"
          />
        </div>

        {/* In-App Browsers vs Standalone */}
        <div
          className="p-5 sm:p-6 rounded-2xl min-w-0 space-y-4"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-lg bg-pink-500/15 text-pink-400 shrink-0">
              <MessageSquare size={18} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-semibold text-white truncate">In-App Browsers</h3>
              <p className="text-xs text-gray-400">
                Links opened inside social &amp; messaging apps vs standard browsers
              </p>
            </div>
          </div>

          <ShareBarList
            items={clicksByInAppBrowser}
            emptyText="In-app browser activity appears when links open inside social or messaging apps."
            labelFormatter={(key) => IN_APP_META[String(key).toLowerCase()]?.label || key}
            gradient={(key) =>
              IN_APP_META[String(key).toLowerCase()]?.color || 'from-indigo-500 to-purple-500'
            }
          />
        </div>
      </div>

      {/* OS, Browsers, Languages & Connection Protocol */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5 min-w-0">
        <div
          className="p-5 rounded-2xl min-w-0 space-y-4"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Cpu size={15} className="text-blue-400 shrink-0" aria-hidden="true" />
            <span>Operating Systems</span>
          </div>
          <ShareBarList
            items={clicksByOS}
            emptyText="No OS data recorded yet."
            gradient="from-blue-500 to-indigo-500"
          />
        </div>

        <div
          className="p-5 rounded-2xl min-w-0 space-y-4"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Globe size={15} className="text-violet-400 shrink-0" aria-hidden="true" />
            <span>Browsers</span>
          </div>
          <ShareBarList
            items={clicksByBrowser}
            emptyText="No browser data recorded yet."
            gradient="from-violet-500 to-purple-500"
          />
        </div>

        <div
          className="p-5 rounded-2xl min-w-0 space-y-4"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Languages size={15} className="text-emerald-400 shrink-0" aria-hidden="true" />
            <span>Visitor Languages</span>
          </div>
          <ShareBarList
            items={clicksByLanguage}
            emptyText="Language preferences appear as new clicks arrive."
            gradient="from-emerald-500 to-teal-400"
          />
        </div>

        <div
          className="p-5 rounded-2xl min-w-0 space-y-4"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Zap size={15} className="text-amber-400 shrink-0" aria-hidden="true" />
            <span>Connection Protocol</span>
          </div>
          <ShareBarList
            items={clicksByProtocol}
            emptyText="HTTP/3 & HTTP/2 stats appear as new clicks arrive."
            labelFormatter={(key) => PROTOCOL_LABELS[key] || key}
            gradient="from-amber-400 to-orange-500"
          />
        </div>
      </div>

      {/* Bot Intelligence Card */}
      <div
        className="p-5 sm:p-6 rounded-2xl min-w-0 space-y-4"
        style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-lg bg-amber-500/15 text-amber-400 shrink-0">
              <Bot size={18} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-semibold text-white truncate">Bot Intelligence</h3>
              <p className="text-xs text-gray-400">
                Understand why automated crawlers &amp; link-preview fetchers visited your links
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs shrink-0">
            {excludeBots ? (
              <span className="px-2.5 py-1 rounded-lg bg-purple-500/15 border border-purple-500/30 text-purple-300 font-medium">
                Exclude Bots filter is ON
              </span>
            ) : (
              <span className="px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 text-gray-300 font-mono">
                Bot share: {Number(engagement?.botRate ?? 0)}%
              </span>
            )}
          </div>
        </div>

        {excludeBots ? (
          <div className="py-6 px-4 text-center rounded-xl bg-white/[0.02] border border-dashed border-white/10 text-xs text-gray-400">
            Bot clicks are currently excluded by your active filter. Turn off{' '}
            <strong className="text-gray-200">Exclude Bots</strong> above to inspect social link
            previews, search crawlers, and uptime monitors.
          </div>
        ) : botCategories.length === 0 ? (
          <div className="py-6 px-4 text-center rounded-xl bg-white/[0.02] border border-dashed border-white/10 text-xs text-gray-400">
            No automated bot traffic detected in this period — 100% clean human clicks!
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {botCategories.map((entry, idx) => {
              const key = String(entry._id || 'scraper_other');
              const meta = BOT_CATEGORY_META[key] || {
                label: key.replace(/_/g, ' '),
                desc: 'Automated crawler traffic',
                color: 'from-amber-500 to-orange-500',
                Icon: Bot,
              };
              const Icon = meta.Icon;
              const count = Number(entry.count || 0);
              const share =
                typeof entry.share === 'number'
                  ? entry.share
                  : totalBotCategoryHits > 0
                    ? Math.round((count / totalBotCategoryHits) * 1000) / 10
                    : 0;

              return (
                <div
                  key={`${key}-${idx}`}
                  className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.07] space-y-2.5 min-w-0"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="p-1.5 rounded-lg bg-white/5 text-amber-300 shrink-0 mt-0.5">
                        <Icon size={14} aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-white truncate">{meta.label}</p>
                        <p className="text-[11px] text-gray-400 leading-relaxed mt-0.5">
                          {meta.desc}
                        </p>
                      </div>
                    </div>
                    <span className="text-xs font-mono font-semibold text-amber-300 shrink-0">
                      {count.toLocaleString()} ({share}%)
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/5 overflow-hidden">
                    <div
                      className={`h-full rounded-full bg-gradient-to-r ${meta.color}`}
                      style={{ width: `${Math.max(share, count > 0 ? 3 : 0)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default TechBotsSection;
