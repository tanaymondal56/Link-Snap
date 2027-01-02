import { Link } from 'react-router';
import { TrendingUp, ArrowUpRight, Users, Link as LinkIcon } from 'lucide-react';
import { prefetchLinkAnalytics } from '../../utils/prefetch';

const TopLinksCard = ({ links = [], userId = null, onSelectLink }) => {
  const items = Array.isArray(links) ? links : [];
  const totalClicks = items.reduce((sum, item) => sum + Number(item.clicks ?? item.count ?? 0), 0);
  const maxClicks = items.reduce(
    (max, item) => Math.max(max, Number(item.clicks ?? item.count ?? 0)),
    0
  );

  return (
    <div
      className="p-5 sm:p-6 rounded-2xl transition-colors duration-300 min-w-0"
      style={{ backgroundColor: 'var(--glass-bg)', border: '1px solid var(--glass-border)' }}
    >
      <div className="flex items-center justify-between gap-2 mb-5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-lg bg-blue-500/15 text-blue-400 shrink-0">
            <TrendingUp size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-semibold text-white truncate">
              Top Performing Links
            </h3>
            <p className="text-xs text-gray-400">
              Click any link to drill into its detailed analytics
            </p>
          </div>
        </div>
        {items.length > 0 && (
          <span className="text-xs text-gray-400 font-mono shrink-0">
            Top {items.length}
          </span>
        )}
      </div>

      {items.length === 0 ? (
        <div className="py-10 text-center space-y-2.5">
          <div className="w-11 h-11 rounded-full bg-white/5 flex items-center justify-center mx-auto text-gray-500">
            <LinkIcon size={20} aria-hidden="true" />
          </div>
          <p className="text-sm font-medium text-gray-300">No link clicks recorded yet</p>
          <p className="text-xs text-gray-500 max-w-xs mx-auto">
            Once visitors click your short links, your top performers will appear here.
          </p>
          <Link
            to="/dashboard/links"
            className="inline-flex items-center gap-1.5 mt-1 px-3.5 py-1.5 rounded-lg text-xs font-medium text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/25 transition-colors"
          >
            <span>Manage My Links</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((item, index) => {
            const slug = item.customAlias || item.shortId;
            const clicks = Number(item.clicks ?? item.count ?? 0);
            const uniques =
              typeof item.uniqueVisitors === 'number'
                ? item.uniqueVisitors
                : typeof item.uniqueCount === 'number'
                  ? item.uniqueCount
                  : null;
            const sharePct =
              typeof item.share === 'number'
                ? item.share
                : totalClicks > 0
                  ? Math.round((clicks / totalClicks) * 1000) / 10
                  : 0;
            const barWidth = maxClicks > 0 ? Math.max((clicks / maxClicks) * 100, clicks > 0 ? 4 : 0) : 0;

            const rankClass =
              index === 0
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                : index === 1
                  ? 'bg-slate-400/20 text-slate-200 border-slate-400/30'
                  : index === 2
                    ? 'bg-orange-500/20 text-orange-300 border-orange-500/30'
                    : 'bg-white/5 text-gray-400 border-white/10';

            return (
              <Link
                key={item._id || item.urlId || slug || index}
                to={`/dashboard/analytics/${encodeURIComponent(slug)}`}
                onClick={(e) => {
                  if (onSelectLink) {
                    e.preventDefault();
                    onSelectLink(slug);
                  }
                }}
                onMouseEnter={() => prefetchLinkAnalytics(slug, userId)}
                onFocus={() => prefetchLinkAnalytics(slug, userId)}
                onTouchStart={() => prefetchLinkAnalytics(slug, userId)}
                className="group block p-3.5 rounded-xl bg-white/[0.02] hover:bg-white/[0.06] border border-white/[0.06] hover:border-blue-500/30 transition-all"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <span
                      className={`w-6 h-6 mt-0.5 rounded-lg border flex items-center justify-center text-xs font-bold shrink-0 ${rankClass}`}
                    >
                      {index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                        <span className="text-sm font-semibold text-white group-hover:text-blue-300 transition-colors truncate">
                          {item.title || `/${slug}`}
                        </span>
                        <span className="text-xs font-mono text-blue-400 shrink-0">/{slug}</span>
                      </div>
                      {item.originalUrl && (
                        <p className="text-xs text-gray-500 truncate mt-0.5">{item.originalUrl}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    <div className="text-right">
                      <p className="text-sm font-bold text-white font-mono">
                        {clicks.toLocaleString()}
                      </p>
                      <div className="flex items-center justify-end gap-1.5 text-[11px] text-gray-400">
                        <span>{sharePct}%</span>
                        {uniques !== null && (
                          <span className="inline-flex items-center gap-0.5 text-violet-300">
                            <Users size={10} aria-hidden="true" />
                            {uniques.toLocaleString()}
                          </span>
                        )}
                      </div>
                    </div>
                    <ArrowUpRight
                      size={16}
                      className="text-gray-500 group-hover:text-blue-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all shrink-0"
                      aria-hidden="true"
                    />
                  </div>
                </div>

                {/* Click Share Bar */}
                <div className="mt-2.5 h-1.5 rounded-full bg-white/5 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-blue-500 to-purple-500 transition-all duration-300"
                    style={{ width: `${barWidth}%` }}
                  />
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default TopLinksCard;
