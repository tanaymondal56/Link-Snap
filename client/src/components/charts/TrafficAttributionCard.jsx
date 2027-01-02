import { useState } from 'react';
import {
  Compass,
  ExternalLink,
  Tag,
  Share2,
  Search,
  Mail,
  Globe,
  MousePointerClick,
  QrCode,
  Lock,
  Eye,
  UserCircle2,
  CornerUpRight,
  Users,
} from 'lucide-react';

const CHANNEL_META = {
  direct: {
    label: 'Direct',
    color: 'from-blue-500 to-cyan-400',
    badge: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
    Icon: MousePointerClick,
  },
  social: {
    label: 'Social',
    color: 'from-pink-500 to-purple-500',
    badge: 'bg-pink-500/15 text-pink-300 border-pink-500/30',
    Icon: Share2,
  },
  search: {
    label: 'Search',
    color: 'from-emerald-500 to-teal-400',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    Icon: Search,
  },
  email: {
    label: 'Email',
    color: 'from-amber-500 to-orange-400',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    Icon: Mail,
  },
  referral: {
    label: 'Referral',
    color: 'from-indigo-500 to-violet-500',
    badge: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
    Icon: Globe,
  },
};

const ENTRY_TYPE_META = {
  redirect: {
    label: 'Direct Redirect',
    color: 'from-blue-500 to-indigo-500',
    badge: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
    Icon: CornerUpRight,
  },
  bio: {
    label: 'Link-in-Bio',
    color: 'from-purple-500 to-pink-500',
    badge: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
    Icon: UserCircle2,
  },
  qr: {
    label: 'QR Code',
    color: 'from-emerald-500 to-teal-400',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    Icon: QrCode,
  },
  preview: {
    label: 'Preview Page',
    color: 'from-cyan-500 to-blue-400',
    badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    Icon: Eye,
  },
  password: {
    label: 'Password Unlock',
    color: 'from-amber-500 to-orange-400',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    Icon: Lock,
  },
};

const UTM_PILLS = [
  { id: 'source', label: 'Source', param: 'utm_source', gradient: 'from-purple-500 to-pink-500' },
  { id: 'medium', label: 'Medium', param: 'utm_medium', gradient: 'from-blue-500 to-cyan-500' },
  { id: 'campaign', label: 'Campaign', param: 'utm_campaign', gradient: 'from-emerald-500 to-teal-400' },
  { id: 'term', label: 'Keyword', param: 'utm_term', gradient: 'from-amber-500 to-orange-500' },
  { id: 'content', label: 'Content', param: 'utm_content', gradient: 'from-indigo-500 to-violet-500' },
];

const safeText = (val, fallback = 'Unknown') => {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed && trimmed !== '[object Object]') return trimmed;
  }
  return fallback;
};

const ProgressRow = ({
  label,
  count,
  total,
  share,
  gradient = 'from-cyan-500 to-blue-500',
  prefix,
}) => {
  const pct =
    typeof share === 'number'
      ? share
      : total > 0
        ? Math.round((count / total) * 1000) / 10
        : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="flex items-center gap-2 text-gray-200 font-medium min-w-0">
          {prefix}
          <span className="truncate">{label}</span>
        </span>
        <span className="text-gray-400 text-xs font-mono shrink-0">
          {count.toLocaleString()} ({pct}%)
        </span>
      </div>
      <div className="h-2 rounded-full bg-white/5 overflow-hidden">
        <div
          className={`h-full rounded-full bg-gradient-to-r ${gradient} transition-all duration-300`}
          style={{ width: `${Math.max(pct, count > 0 ? 2 : 0)}%` }}
        />
      </div>
    </div>
  );
};

const TrafficAttributionCard = ({
  clicksByChannel = [],
  clicksByReferrer = [],
  clicksByEntryType = [],
  clicksByUtmSource = [],
  clicksByUtmMedium = [],
  clicksByUtmCampaign = [],
  clicksByUtmTerm = [],
  clicksByUtmContent = [],
  utmMatrix = [],
  fullView = false,
}) => {
  const [activeTab, setActiveTab] = useState('channels');
  const [utmDim, setUtmDim] = useState('source');

  const channels = Array.isArray(clicksByChannel) ? clicksByChannel : [];
  const referrers = Array.isArray(clicksByReferrer) ? clicksByReferrer : [];
  const entryTypes = Array.isArray(clicksByEntryType) ? clicksByEntryType : [];
  const matrix = Array.isArray(utmMatrix) ? utmMatrix : [];

  const utmDimensions = {
    source: Array.isArray(clicksByUtmSource) ? clicksByUtmSource : [],
    medium: Array.isArray(clicksByUtmMedium) ? clicksByUtmMedium : [],
    campaign: Array.isArray(clicksByUtmCampaign) ? clicksByUtmCampaign : [],
    term: Array.isArray(clicksByUtmTerm) ? clicksByUtmTerm : [],
    content: Array.isArray(clicksByUtmContent) ? clicksByUtmContent : [],
  };

  const hasAnyUtm =
    matrix.length > 0 ||
    Object.values(utmDimensions).some((arr) => arr.length > 0);

  const channelTotal = channels.reduce((sum, item) => sum + Number(item.count || 0), 0);
  const referrerTotal = referrers.reduce((sum, item) => sum + Number(item.count || 0), 0);
  const entryTotal = entryTypes.reduce((sum, item) => sum + Number(item.count || 0), 0);

  const activeUtmList = utmDimensions[utmDim] || [];
  const activeUtmMeta = UTM_PILLS.find((p) => p.id === utmDim) || UTM_PILLS[0];
  const activeUtmTotal = activeUtmList.reduce((sum, item) => sum + Number(item.count || 0), 0);

  const renderChannels = () =>
    channels.length === 0 ? (
      <div className="py-8 text-center text-sm text-gray-500">
        No traffic channel data recorded for this period yet.
      </div>
    ) : (
      <div className="space-y-3.5">
        {channels.map((entry, idx) => {
          const key = String(entry._id || 'direct').toLowerCase();
          const meta = CHANNEL_META[key] || {
            label: entry._id || 'Direct',
            color: 'from-slate-400 to-slate-500',
            badge: 'bg-white/10 text-gray-300 border-white/15',
            Icon: Globe,
          };
          const ChannelIcon = meta.Icon;
          return (
            <ProgressRow
              key={`${key}-${idx}`}
              label={meta.label}
              count={Number(entry.count || 0)}
              total={channelTotal}
              share={entry.share}
              gradient={meta.color}
              prefix={
                <span
                  className={`inline-flex items-center justify-center w-6 h-6 rounded-lg border shrink-0 ${meta.badge}`}
                >
                  <ChannelIcon size={12} aria-hidden="true" />
                </span>
              }
            />
          );
        })}
      </div>
    );

  const renderEntryTypes = () =>
    entryTypes.length === 0 ? (
      <div className="py-8 text-center text-sm text-gray-500">
        No entry source breakdown recorded yet.
      </div>
    ) : (
      <div className="space-y-3.5">
        {entryTypes.map((entry, idx) => {
          const key = String(entry._id || 'redirect').toLowerCase();
          const meta = ENTRY_TYPE_META[key] || {
            label: entry._id || 'Direct Redirect',
            color: 'from-blue-500 to-indigo-500',
            badge: 'bg-white/10 text-gray-300 border-white/15',
            Icon: CornerUpRight,
          };
          const EntryIcon = meta.Icon;
          return (
            <ProgressRow
              key={`${key}-${idx}`}
              label={meta.label}
              count={Number(entry.count || 0)}
              total={entryTotal}
              share={entry.share}
              gradient={meta.color}
              prefix={
                <span
                  className={`inline-flex items-center justify-center w-6 h-6 rounded-lg border shrink-0 ${meta.badge}`}
                >
                  <EntryIcon size={12} aria-hidden="true" />
                </span>
              }
            />
          );
        })}
      </div>
    );

  const renderReferrers = () =>
    referrers.length === 0 ? (
      <div className="py-8 text-center text-sm text-gray-500">
        No referrer domains recorded for this period yet.
      </div>
    ) : (
      <div className="space-y-3">
        {referrers.map((entry, idx) => {
          const rawLabel = safeText(entry?._id ?? entry?.referrer ?? entry?.name, 'direct');
          const displayLabel =
            rawLabel.toLowerCase() === 'direct' ? 'Direct / Unspecified' : rawLabel;
          return (
            <ProgressRow
              key={`${rawLabel}-${idx}`}
              label={displayLabel}
              count={Number(entry.count || 0)}
              total={referrerTotal}
              share={entry.share}
              gradient="from-cyan-500 to-blue-500"
            />
          );
        })}
      </div>
    );

  const renderUtmSection = () => {
    if (!hasAnyUtm) {
      return (
        <div className="py-8 px-4 text-center rounded-xl bg-white/[0.02] border border-dashed border-white/10 space-y-2">
          <div className="w-10 h-10 rounded-full bg-purple-500/10 text-purple-400 flex items-center justify-center mx-auto">
            <Tag size={18} aria-hidden="true" />
          </div>
          <p className="text-sm font-medium text-gray-200">No UTM campaign tags captured yet</p>
          <p className="text-xs text-gray-400 max-w-md mx-auto leading-relaxed">
            Append{' '}
            <span className="font-mono text-blue-300">
              ?utm_source=...&amp;utm_medium=...&amp;utm_campaign=...
            </span>{' '}
            when sharing your short links to populate full campaign attribution automatically — zero
            cookies required.
          </p>
        </div>
      );
    }

    return (
      <div className="space-y-5 min-w-0">
        {/* Full UTM Attribution Matrix */}
        {matrix.length > 0 && (
          <div className="space-y-2.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
                Campaign Attribution Matrix (Source / Medium / Campaign)
              </h4>
              <span className="text-[11px] text-gray-500 font-mono">
                Top {matrix.length}
              </span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-white/10 bg-white/[0.02]">
              <table className="w-full text-left text-xs min-w-[520px]">
                <thead>
                  <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-gray-400 bg-white/[0.02]">
                    <th className="py-2.5 px-3 font-semibold">Source</th>
                    <th className="py-2.5 px-3 font-semibold">Medium</th>
                    <th className="py-2.5 px-3 font-semibold">Campaign</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Clicks</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Unique</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {matrix.map((row, idx) => {
                    const share = typeof row.share === 'number' ? row.share : 0;
                    return (
                      <tr
                        key={`${row.source}-${row.medium}-${row.campaign}-${idx}`}
                        className="hover:bg-white/[0.03] transition-colors"
                      >
                        <td className="py-2.5 px-3 font-medium text-purple-300 truncate max-w-[140px]">
                          {row.source || '—'}
                        </td>
                        <td className="py-2.5 px-3 text-cyan-300 truncate max-w-[120px]">
                          {row.medium || '—'}
                        </td>
                        <td className="py-2.5 px-3 text-gray-200 truncate max-w-[160px]">
                          {row.campaign || '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-white">
                          {Number(row.clicks || 0).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-violet-300">
                          <span className="inline-flex items-center justify-end gap-1">
                            <Users size={11} aria-hidden="true" />
                            {Number(row.uniqueVisitors || 0).toLocaleString()}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-gray-300 w-28">
                          <div className="flex items-center justify-end gap-2">
                            <div className="w-12 h-1.5 rounded-full bg-white/10 overflow-hidden hidden sm:block">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-purple-500 to-cyan-400"
                                style={{ width: `${Math.max(share, row.clicks > 0 ? 4 : 0)}%` }}
                              />
                            </div>
                            <span>{share}%</span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Dimension Pills: Source / Medium / Campaign / Term / Content */}
        <div className="space-y-3 min-w-0">
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="tablist"
            aria-label="UTM parameter breakdown"
          >
            {UTM_PILLS.map((pill) => {
              const count = utmDimensions[pill.id]?.length || 0;
              return (
                <button
                  key={pill.id}
                  type="button"
                  role="tab"
                  aria-selected={utmDim === pill.id}
                  title={pill.param}
                  onClick={() => setUtmDim(pill.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors border ${
                    utmDim === pill.id
                      ? 'bg-purple-600 text-white border-purple-500'
                      : 'bg-white/5 text-gray-400 border-white/10 hover:text-white hover:bg-white/10'
                  }`}
                >
                  {pill.label}
                  {count > 0 && <span className="ml-1.5 opacity-75">({count})</span>}
                </button>
              );
            })}
          </div>

          {activeUtmList.length === 0 ? (
            <p className="text-xs text-gray-500 py-4">
              No {activeUtmMeta.label.toLowerCase()} (<span className="font-mono">{activeUtmMeta.param}</span>) tags recorded yet.
            </p>
          ) : (
            <div className="space-y-2.5">
              {activeUtmList.slice(0, 10).map((entry, idx) => (
                <ProgressRow
                  key={`${utmDim}-${safeText(entry?._id, String(idx))}-${idx}`}
                  label={safeText(entry?._id)}
                  count={Number(entry.count || 0)}
                  total={activeUtmTotal}
                  share={entry.share}
                  gradient={activeUtmMeta.gradient}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    );
  };

  // Full Deep-Dive Layout (Traffic & UTMs Tab)
  if (fullView) {
    return (
      <div className="space-y-6 min-w-0">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 min-w-0">
          {/* Channels */}
          <div
            className="p-5 sm:p-6 rounded-2xl min-w-0 space-y-4"
            style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
          >
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-lg bg-cyan-500/15 text-cyan-400 shrink-0">
                <Compass size={18} aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-white">Traffic Channels</h3>
                <p className="text-xs text-gray-400">Traffic distribution across source categories</p>
              </div>
            </div>
            {renderChannels()}
          </div>

          {/* Click Entry Sources */}
          <div
            className="p-5 sm:p-6 rounded-2xl min-w-0 space-y-4"
            style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
          >
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-lg bg-purple-500/15 text-purple-400 shrink-0">
                <QrCode size={18} aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-white">Click Entry Sources</h3>
                <p className="text-xs text-gray-400">
                  Direct redirect, Link-in-Bio, QR scans, preview &amp; password unlocks
                </p>
              </div>
            </div>
            {renderEntryTypes()}
          </div>
        </div>

        {/* Top Referrers */}
        <div
          className="p-5 sm:p-6 rounded-2xl min-w-0 space-y-4"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-blue-500/15 text-blue-400 shrink-0">
              <ExternalLink size={18} aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-white">Top Referrer Domains</h3>
              <p className="text-xs text-gray-400">
                Sanitized hostnames only — paths &amp; query tokens stripped for privacy
              </p>
            </div>
          </div>
          {renderReferrers()}
        </div>

        {/* Full UTM Attribution Card */}
        <div
          className="p-5 sm:p-6 rounded-2xl min-w-0 space-y-4"
          style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
        >
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-pink-500/15 text-pink-400 shrink-0">
              <Tag size={18} aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-white">UTM Campaign Attribution</h3>
              <p className="text-xs text-gray-400">
                Source / Medium / Campaign matrix + all 5 UTM dimensions
              </p>
            </div>
          </div>
          {renderUtmSection()}
        </div>
      </div>
    );
  }

  // Compact Tabbed Card (Overview Tab)
  const tabs = [
    { id: 'channels', label: 'Channels', Icon: Compass },
    { id: 'entry', label: 'Entry', Icon: QrCode },
    { id: 'referrers', label: 'Referrers', Icon: ExternalLink },
    { id: 'utm', label: 'UTMs', Icon: Tag },
  ];

  return (
    <div
      className="p-5 sm:p-6 rounded-2xl transition-colors duration-300 min-w-0"
      style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-lg bg-cyan-500/15 text-cyan-400 shrink-0">
            <Compass size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-semibold text-white truncate">
              Traffic Sources &amp; Attribution
            </h3>
            <p className="text-xs text-gray-400">
              Channels, entry paths, referrers &amp; UTM campaigns
            </p>
          </div>
        </div>

        <div
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-white/5 border border-white/10 self-start sm:self-auto"
          role="tablist"
          aria-label="Traffic attribution breakdown"
        >
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                activeTab === tab.id
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-gray-400 hover:text-white hover:bg-white/5'
              }`}
            >
              <tab.Icon size={12} aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'channels' && renderChannels()}
      {activeTab === 'entry' && renderEntryTypes()}
      {activeTab === 'referrers' && renderReferrers()}
      {activeTab === 'utm' && renderUtmSection()}
    </div>
  );
};

export default TrafficAttributionCard;
