import { useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from 'recharts';
import { Clock, Sparkles } from 'lucide-react';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_FULL_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

const formatHourLabel = (hour) => {
  const h = Number(hour);
  if (h === 0) return '12a';
  if (h === 12) return '12p';
  return h < 12 ? `${h}a` : `${h - 12}p`;
};

const formatHourRange = (hour) => {
  const h = Number(hour);
  const next = (h + 1) % 24;
  const fmt = (val) => {
    if (val === 0) return '12:00 AM';
    if (val === 12) return '12:00 PM';
    return val < 12 ? `${val}:00 AM` : `${val - 12}:00 PM`;
  };
  return `${fmt(h)} – ${fmt(next)}`;
};

const normalizeHours = (rawHours = []) => {
  const countsByHour = new Map();
  if (Array.isArray(rawHours)) {
    for (const item of rawHours) {
      const h = Number(item?._id ?? item?.hour);
      if (!Number.isNaN(h) && h >= 0 && h <= 23) {
        countsByHour.set(h, (countsByHour.get(h) || 0) + Number(item.count || 0));
      }
    }
  }
  return Array.from({ length: 24 }, (_, hour) => ({
    key: hour,
    label: formatHourLabel(hour),
    fullLabel: formatHourRange(hour),
    count: countsByHour.get(hour) || 0,
  }));
};

const normalizeDays = (rawDays = []) => {
  const countsByDay = new Map();
  if (Array.isArray(rawDays)) {
    // Support both 0..6 (Sun=0..Sat=6) and MongoDB $dayOfWeek 1..7 (Sun=1..Sat=7)
    const numericIds = rawDays
      .map((d) => Number(d?._id ?? d?.day))
      .filter((n) => !Number.isNaN(n));
    const usesOneBased = numericIds.some((n) => n === 7) && !numericIds.some((n) => n === 0);

    for (const item of rawDays) {
      const rawId = Number(item?._id ?? item?.day);
      if (Number.isNaN(rawId)) continue;
      const idx = usesOneBased ? rawId - 1 : rawId;
      if (idx >= 0 && idx <= 6) {
        countsByDay.set(idx, (countsByDay.get(idx) || 0) + Number(item.count || 0));
      }
    }
  }
  return DAY_NAMES.map((short, idx) => ({
    key: idx,
    label: short,
    fullLabel: DAY_FULL_NAMES[idx],
    count: countsByDay.get(idx) || 0,
  }));
};

const ActivityTooltip = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0]?.payload;
  const count = Number(item?.count || 0);
  return (
    <div
      className="rounded-xl px-3 py-2 text-xs shadow-2xl backdrop-blur-xl"
      style={{
        backgroundColor: 'rgba(10, 15, 28, 0.94)',
        border: '1px solid rgba(255, 255, 255, 0.12)',
      }}
    >
      <p className="font-semibold text-white">{item?.fullLabel}</p>
      <p className="text-blue-300 font-mono mt-0.5">
        {count.toLocaleString()} click{count === 1 ? '' : 's'}
      </p>
    </div>
  );
};

const PeakActivityChart = ({ clicksByHour = [], clicksByDayOfWeek = [], tz = 'UTC' }) => {
  const [mode, setMode] = useState('hour');

  const hoursData = normalizeHours(clicksByHour);
  const daysData = normalizeDays(clicksByDayOfWeek);

  const activeData = mode === 'hour' ? hoursData : daysData;
  const totalInView = activeData.reduce((sum, item) => sum + item.count, 0);
  const maxVal = activeData.reduce((max, item) => Math.max(max, item.count), 0);

  const peakHour = hoursData.reduce(
    (best, cur) => (cur.count > best.count ? cur : best),
    hoursData[0]
  );
  const peakDay = daysData.reduce(
    (best, cur) => (cur.count > best.count ? cur : best),
    daysData[0]
  );

  return (
    <div className="w-full min-w-0 space-y-4">
      {/* Header Controls & Peak Callouts */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {peakHour?.count > 0 && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-500/10 border border-blue-500/20 text-blue-300">
              <Clock size={12} aria-hidden="true" />
              <span>
                Peak hour: <strong className="text-white">{peakHour.fullLabel}</strong>
              </span>
            </span>
          )}
          {peakDay?.count > 0 && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-purple-500/10 border border-purple-500/20 text-purple-300">
              <Sparkles size={12} aria-hidden="true" />
              <span>
                Best day: <strong className="text-white">{peakDay.fullLabel}</strong>
              </span>
            </span>
          )}
        </div>

        <div
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-white/5 border border-white/10 self-start sm:self-auto"
          role="tablist"
          aria-label="Activity cadence view"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'hour'}
            onClick={() => setMode('hour')}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
              mode === 'hour'
                ? 'bg-blue-600 text-white'
                : 'text-gray-400 hover:text-white hover:bg-white/5'
            }`}
          >
            24-Hour
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'day'}
            onClick={() => setMode('day')}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
              mode === 'day'
                ? 'bg-blue-600 text-white'
                : 'text-gray-400 hover:text-white hover:bg-white/5'
            }`}
          >
            Day of Week
          </button>
        </div>
      </div>

      {totalInView === 0 ? (
        <div className="h-52 flex flex-col items-center justify-center text-center text-sm text-gray-500 px-4">
          <p>No click timing data available yet for this period.</p>
        </div>
      ) : (
        <div className="h-56 w-full min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={activeData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid
                strokeDasharray="3 3"
                stroke="rgba(148, 163, 184, 0.12)"
                vertical={false}
              />
              <XAxis
                dataKey="label"
                stroke="#64748b"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                interval={mode === 'hour' ? 2 : 0}
              />
              <YAxis
                stroke="#64748b"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                allowDecimals={false}
                width={32}
              />
              <Tooltip
                cursor={{ fill: 'rgba(255, 255, 255, 0.04)' }}
                content={<ActivityTooltip />}
              />
              <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={mode === 'hour' ? 18 : 40}>
                {activeData.map((entry) => {
                  const intensity = maxVal > 0 ? entry.count / maxVal : 0;
                  const fill =
                    intensity >= 0.8
                      ? '#a78bfa'
                      : intensity >= 0.45
                        ? '#60a5fa'
                        : 'rgba(96, 165, 250, 0.35)';
                  return <Cell key={entry.key} fill={fill} />;
                })}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      <p className="text-[11px] text-gray-500 text-right">
        Grouped in your local timezone ({tz})
      </p>
    </div>
  );
};

export default PeakActivityChart;
