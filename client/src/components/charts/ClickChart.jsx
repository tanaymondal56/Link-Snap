import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { formatDate } from '../../utils/dateUtils';

const formatBucketLabel = (raw, compact = false) => {
  if (raw == null) return '';
  const str = String(raw).trim();

  // Hourly bucket like "2026-01-02 14:00" or "2026-01-02T14:00"
  const hourlyMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2})(?::(\d{2}))?/);
  if (hourlyMatch) {
    const [, y, m, d, hh, mm = '00'] = hourlyMatch;
    const dt = new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm));
    if (!Number.isNaN(dt.getTime())) {
      return new Intl.DateTimeFormat('default', compact
        ? { hour: 'numeric', hour12: true }
        : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }
      ).format(dt);
    }
  }

  // Pure calendar date "YYYY-MM-DD"
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    if (compact) {
      const [year, month, day] = str.split('-').map(Number);
      const dt = new Date(year, month - 1, day);
      if (!Number.isNaN(dt.getTime())) {
        return new Intl.DateTimeFormat('default', {
          month: 'short',
          day: 'numeric',
        }).format(dt);
      }
    }
    return formatDate(str);
  }

  return formatDate(str);
};

const CustomTooltip = ({ active, payload, label }) => {
  if (!active || !payload || payload.length === 0) return null;

  const clicksItem = payload.find((p) => p.dataKey === 'count');
  const uniqueItem = payload.find((p) => p.dataKey === 'uniqueCount');

  return (
    <div
      className="rounded-xl px-3.5 py-2.5 text-xs shadow-2xl backdrop-blur-xl"
      style={{
        backgroundColor: 'rgba(10, 15, 28, 0.94)',
        border: '1px solid rgba(255, 255, 255, 0.12)',
      }}
    >
      <p className="font-semibold text-gray-200 mb-1.5">{formatBucketLabel(label, false)}</p>
      <div className="space-y-1">
        {clicksItem && (
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-gray-300">
              <span className="w-2 h-2 rounded-full bg-blue-400" />
              Total Clicks
            </span>
            <span className="font-mono font-semibold text-white">
              {Number(clicksItem.value || 0).toLocaleString()}
            </span>
          </div>
        )}
        {uniqueItem && typeof uniqueItem.value === 'number' && (
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-gray-300">
              <span className="w-2 h-2 rounded-full bg-violet-400" />
              Unique Visitors
            </span>
            <span className="font-mono font-semibold text-violet-200">
              {Number(uniqueItem.value || 0).toLocaleString()}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

const ClickChart = ({ data = [], chartType = 'area', height = 300 }) => {
  const normalized = Array.isArray(data)
    ? data.map((item) => ({
        _id: item._id ?? item.date ?? '',
        count: Number(item.count ?? 0),
        uniqueCount:
          typeof item.uniqueCount === 'number'
            ? item.uniqueCount
            : typeof item.uniqueVisitors === 'number'
              ? item.uniqueVisitors
              : undefined,
      }))
    : [];

  if (normalized.length === 0) {
    return (
      <div className="h-64 flex flex-col items-center justify-center text-center text-gray-500 px-4">
        <p className="text-sm font-medium text-gray-400">No click activity recorded in this period</p>
        <p className="text-xs text-gray-500 mt-1">
          Share your links or expand the date range to see trend data.
        </p>
      </div>
    );
  }

  const hasUniqueSeries = normalized.some((item) => typeof item.uniqueCount === 'number');

  const commonAxes = (
    <>
      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.14)" vertical={false} />
      <XAxis
        dataKey="_id"
        stroke="#64748b"
        tick={{ fill: '#94a3b8', fontSize: 11 }}
        tickLine={false}
        axisLine={false}
        minTickGap={24}
        tickFormatter={(date) => formatBucketLabel(date, true)}
      />
      <YAxis
        stroke="#64748b"
        tick={{ fill: '#94a3b8', fontSize: 11 }}
        tickLine={false}
        axisLine={false}
        allowDecimals={false}
        width={38}
      />
      <Tooltip content={<CustomTooltip />} cursor={{ fill: 'rgba(255, 255, 255, 0.04)' }} />
    </>
  );

  return (
    <div className="w-full min-w-0 space-y-3">
      {/* Compact Legend */}
      <div className="flex flex-wrap items-center gap-4 text-xs text-gray-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-blue-400" />
          Total Clicks
        </span>
        {hasUniqueSeries && (
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-violet-400" />
            Unique Visitors
          </span>
        )}
      </div>

      <div className="w-full min-w-0" style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          {chartType === 'bar' ? (
            <BarChart data={normalized} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              {commonAxes}
              <Bar
                dataKey="count"
                name="Total Clicks"
                fill="#60a5fa"
                radius={[4, 4, 0, 0]}
                maxBarSize={32}
              />
              {hasUniqueSeries && (
                <Bar
                  dataKey="uniqueCount"
                  name="Unique Visitors"
                  fill="#a78bfa"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={32}
                />
              )}
            </BarChart>
          ) : (
            <AreaChart data={normalized} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="lsColorClicks" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#60a5fa" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#60a5fa" stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id="lsColorUnique" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#a78bfa" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#a78bfa" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              {commonAxes}
              <Area
                type="monotone"
                dataKey="count"
                name="Total Clicks"
                stroke="#60a5fa"
                strokeWidth={2.5}
                fillOpacity={1}
                fill="url(#lsColorClicks)"
                activeDot={{ r: 5, strokeWidth: 2, stroke: '#0f172a', fill: '#60a5fa' }}
              />
              {hasUniqueSeries && (
                <Area
                  type="monotone"
                  dataKey="uniqueCount"
                  name="Unique Visitors"
                  stroke="#a78bfa"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                  fillOpacity={1}
                  fill="url(#lsColorUnique)"
                  activeDot={{ r: 4, strokeWidth: 2, stroke: '#0f172a', fill: '#a78bfa' }}
                />
              )}
            </AreaChart>
          )}
        </ResponsiveContainer>
      </div>
    </div>
  );
};

export default ClickChart;
