import {
  Activity,
  ShieldCheck,
  Globe,
  Monitor,
  Smartphone,
  Tablet,
  Bot,
  Compass,
} from 'lucide-react';
import { formatDateTime } from '../../utils/dateUtils';

const ENTRY_LABELS = {
  redirect: 'Redirect',
  bio: 'Link-in-Bio',
  qr: 'QR Code',
  preview: 'Preview',
  password: 'Password',
};

const BOT_LABELS = {
  social_preview: 'Social Preview',
  search_crawler: 'Search Crawler',
  monitoring: 'Monitor',
  scraper_other: 'Bot',
};

const IN_APP_LABELS = {
  instagram: 'Instagram',
  tiktok: 'TikTok',
  whatsapp: 'WhatsApp',
  facebook: 'Facebook',
  linkedin: 'LinkedIn',
  telegram: 'Telegram',
  x: 'X',
  snapchat: 'Snapchat',
  reddit: 'Reddit',
  line: 'LINE',
  wechat: 'WeChat',
};

const DeviceIcon = ({ device }) => {
  const lower = String(device || '').toLowerCase();
  if (lower.includes('mobile') || lower.includes('phone')) {
    return <Smartphone size={13} className="text-purple-400 shrink-0" aria-hidden="true" />;
  }
  if (lower.includes('tablet')) {
    return <Tablet size={13} className="text-cyan-400 shrink-0" aria-hidden="true" />;
  }
  return <Monitor size={13} className="text-blue-400 shrink-0" aria-hidden="true" />;
};

const RecentActivityFeed = ({ clicks = [], maxItems = 20, compact = false }) => {
  const items = Array.isArray(clicks) ? clicks : [];
  const visible = items.slice(0, maxItems);

  return (
    <div
      className="p-5 sm:p-6 rounded-2xl transition-colors duration-300 min-w-0"
      style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-lg bg-emerald-500/15 text-emerald-400 shrink-0">
            <Activity size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-semibold text-white truncate">
              Recent Activity Feed
            </h3>
            <p className="text-xs text-gray-400">
              {compact
                ? `Latest ${visible.length || maxItems} anonymized clicks`
                : `Last ${Math.min(items.length, maxItems) || maxItems} anonymized clicks`}
            </p>
          </div>
        </div>

        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-[11px] font-medium text-emerald-300 self-start sm:self-auto shrink-0">
          <ShieldCheck size={12} aria-hidden="true" />
          <span>Zero IPs · Anonymized</span>
        </span>
      </div>

      {visible.length === 0 ? (
        <div className="py-10 text-center text-sm text-gray-500">
          No recent click events recorded in this period yet.
        </div>
      ) : (
        <div className="divide-y divide-white/[0.06]">
          {visible.map((click, idx) => {
            const locationParts = [click.city, click.region, click.country].filter(
              (v, i, arr) => typeof v === 'string' && v.trim() && v !== 'Unknown' && arr.indexOf(v) === i
            );
            const locationText =
              locationParts.length > 0 ? locationParts.join(', ') : 'Unspecified Location';
            const techParts = [click.deviceVendor, click.device, click.os, click.browser].filter(
              (v) => typeof v === 'string' && v.trim() && v !== 'Unknown'
            );
            const techText = techParts.length > 0 ? techParts.join(' · ') : 'Standard Browser';
            const referrerText =
              click.referrer && String(click.referrer).toLowerCase() !== 'direct'
                ? click.referrer
                : 'Direct';
            const channelText = click.channel || 'direct';
            const inAppLabel =
              click.inAppBrowser && click.inAppBrowser !== 'standalone'
                ? IN_APP_LABELS[String(click.inAppBrowser).toLowerCase()] || click.inAppBrowser
                : null;
            const entryLabel =
              click.entryType && click.entryType !== 'redirect'
                ? ENTRY_LABELS[click.entryType] || click.entryType
                : null;
            const botLabel = click.isBot
              ? BOT_LABELS[click.botCategory] || 'Bot'
              : null;

            return (
              <div
                key={click._id || `${click.timestamp}-${idx}`}
                className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-w-0">
                  {/* Location */}
                  <span className="inline-flex items-center gap-1.5 text-gray-200 font-medium min-w-0">
                    <Globe size={13} className="text-emerald-400 shrink-0" aria-hidden="true" />
                    <span className="truncate">{locationText}</span>
                  </span>

                  {/* Device / Vendor / OS / Browser */}
                  <span className="inline-flex items-center gap-1.5 text-gray-400 min-w-0">
                    <DeviceIcon device={click.device} />
                    <span className="truncate">{techText}</span>
                  </span>

                  {/* Channel & Referrer */}
                  <span className="inline-flex items-center gap-1.5 text-gray-400 min-w-0">
                    <Compass size={12} className="text-cyan-400 shrink-0" aria-hidden="true" />
                    <span className="capitalize text-cyan-300">{channelText}</span>
                    {referrerText !== 'Direct' && (
                      <span className="text-gray-500 truncate max-w-[160px]">
                        ({referrerText})
                      </span>
                    )}
                  </span>

                  {/* Optional Badges */}
                  {inAppLabel && (
                    <span className="px-2 py-0.5 rounded-md bg-pink-500/15 border border-pink-500/30 text-pink-300 text-[10px] font-medium">
                      {inAppLabel}
                    </span>
                  )}
                  {entryLabel && (
                    <span className="px-2 py-0.5 rounded-md bg-blue-500/15 border border-blue-500/30 text-blue-300 text-[10px] font-medium">
                      {entryLabel}
                    </span>
                  )}
                  {botLabel && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[10px] font-semibold">
                      <Bot size={10} aria-hidden="true" />
                      {botLabel}
                    </span>
                  )}
                  {click.deviceMatchType && (
                    <span className="px-2 py-0.5 rounded-md bg-purple-500/15 border border-purple-500/30 text-purple-300 text-[10px] font-medium">
                      Device: {click.deviceMatchType}
                    </span>
                  )}
                  {click.timeMatchType && (
                    <span className="px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-[10px] font-medium">
                      Time: {click.timeMatchType}
                    </span>
                  )}
                  {click.httpProtocol && (
                    <span className="px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-gray-300 font-mono text-[10px] font-medium">
                      {click.httpProtocol}
                    </span>
                  )}
                  {click.privacyRestricted && (
                    <span
                      title="Visitor enabled browser privacy controls (Sec-GPC / DNT) — granular details omitted"
                      className="px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-[10px] font-medium"
                    >
                      Privacy Mode
                    </span>
                  )}
                </div>

                {/* Timestamp */}
                <span className="text-gray-500 font-mono text-[11px] shrink-0">
                  {formatDateTime(click.timestamp)}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default RecentActivityFeed;
