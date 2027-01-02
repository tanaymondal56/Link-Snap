import { useState } from 'react';
import { Calendar, Clock, Sparkles, Flame, Sunrise, Sun, Sunset, Moon } from 'lucide-react';

const TIME_OF_DAY_META = {
  morning: { Icon: Sunrise, color: 'text-amber-300', bar: 'from-amber-400 to-orange-400' },
  afternoon: { Icon: Sun, color: 'text-yellow-300', bar: 'from-yellow-400 to-amber-400' },
  evening: { Icon: Sunset, color: 'text-purple-300', bar: 'from-purple-500 to-pink-500' },
  night: { Icon: Moon, color: 'text-blue-300', bar: 'from-blue-500 to-indigo-500' },
};

const DAYS = [
  { idx: 0, short: 'Sun', full: 'Sunday' },
  { idx: 1, short: 'Mon', full: 'Monday' },
  { idx: 2, short: 'Tue', full: 'Tuesday' },
  { idx: 3, short: 'Wed', full: 'Wednesday' },
  { idx: 4, short: 'Thu', full: 'Thursday' },
  { idx: 5, short: 'Fri', full: 'Friday' },
  { idx: 6, short: 'Sat', full: 'Saturday' },
];

const HOURS = Array.from({ length: 24 }, (_, h) => h);

const formatHourShort = (h) => {
  if (h === 0) return '12a';
  if (h === 12) return '12p';
  return h < 12 ? `${h}a` : `${h - 12}p`;
};

const formatHourRange = (h) => {
  const next = (h + 1) % 24;
  const fmt = (val) => {
    if (val === 0) return '12:00 AM';
    if (val === 12) return '12:00 PM';
    return val < 12 ? `${val}:00 AM` : `${val - 12}:00 PM`;
  };
  return `${fmt(h)}–${fmt(next)}`;
};

const getIntensityClass = (count, maxCount) => {
  if (!count || maxCount <= 0) return 'bg-white/[0.04] border-white/[0.04]';
  const ratio = count / maxCount;
  if (ratio >= 0.8) return 'bg-violet-500 border-violet-300/60 shadow-sm shadow-violet-500/30';
  if (ratio >= 0.55) return 'bg-blue-500 border-blue-400/50';
  if (ratio >= 0.3) return 'bg-blue-500/55 border-blue-400/30';
  return 'bg-blue-500/25 border-blue-400/15';
};

const ActivityHeatmap = ({ activityMatrix = null, timing = null, tz = 'UTC' }) => {
  const [activeCell, setActiveCell] = useState(null);

  const cells = Array.isArray(activityMatrix?.cells) ? activityMatrix.cells : [];
  const countMap = new Map();
  let computedMax = 0;
  let peakSlot = null;

  for (const cell of cells) {
    const day = Number(cell.day);
    const hour = Number(cell.hour);
    const count = Number(cell.count || 0);
    if (day >= 0 && day <= 6 && hour >= 0 && hour <= 23 && count > 0) {
      const key = `${day}:${hour}`;
      countMap.set(key, count);
      if (count > computedMax) {
        computedMax = count;
        peakSlot = { day, hour, count };
      }
    }
  }

  const maxCount = Math.max(Number(activityMatrix?.maxCount || 0), computedMax);
  const weekdayShare = Number(timing?.weekdayShare ?? 0);
  const weekendShare = Number(timing?.weekendShare ?? 0);
  const ratio = timing?.weekdayVsWeekendRatio;
  const timeOfDayBuckets = Array.isArray(timing?.timeOfDay) ? timing.timeOfDay : [];
  const peakBucketId = timing?.peakTimeOfDay?.id || null;

  const displayCell = activeCell || peakSlot;

  return (
    <div className="space-y-5 min-w-0">
      {/* Top Timing Summary: Best Window + Weekday vs Weekend Lift */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="p-4 rounded-xl bg-white/[0.03] border border-white/10 space-y-2 min-w-0">
          <div className="flex items-center gap-2 text-xs font-medium text-indigo-300">
            <Flame size={14} className="shrink-0" aria-hidden="true" />
            <span>Hottest Engagement Window</span>
          </div>
          <p className="text-base font-bold text-white truncate">
            {timing?.bestWindowLabel ||
              (peakSlot
                ? `${DAYS[peakSlot.day].full}s · ${formatHourRange(peakSlot.hour)}`
                : 'Waiting for click activity')}
          </p>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-400">
            {timing?.peakHour && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-500/10 border border-blue-500/20 text-blue-300">
                <Clock size={11} aria-hidden="true" />
                Peak Hour: {timing.peakHour.label} ({timing.peakHour.share}%)
              </span>
            )}
            {timing?.peakDay && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-purple-500/10 border border-purple-500/20 text-purple-300">
                <Calendar size={11} aria-hidden="true" />
                Best Day: {timing.peakDay.label} ({timing.peakDay.share}%)
              </span>
            )}
          </div>
        </div>

        {/* Weekday vs Weekend Split */}
        <div className="p-4 rounded-xl bg-white/[0.03] border border-white/10 space-y-2.5 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-gray-300 flex items-center gap-1.5">
              <Sparkles size={13} className="text-cyan-400 shrink-0" aria-hidden="true" />
              Weekday vs Weekend Split
            </span>
            {typeof ratio === 'number' && Number.isFinite(ratio) && (
              <span className="px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold bg-cyan-500/15 border border-cyan-500/25 text-cyan-300">
                {ratio >= 1
                  ? `${ratio.toFixed(2)}× weekday pace`
                  : `${(1 / Math.max(ratio, 0.01)).toFixed(2)}× weekend pace`}
              </span>
            )}
          </div>

          <div className="h-2.5 rounded-full bg-white/10 overflow-hidden flex">
            <div
              className="h-full bg-gradient-to-r from-blue-500 to-indigo-400 transition-all duration-300"
              style={{ width: `${weekdayShare}%` }}
            />
            <div
              className="h-full bg-gradient-to-r from-purple-500 to-pink-500 transition-all duration-300"
              style={{ width: `${weekendShare}%` }}
            />
          </div>

          <div className="flex items-center justify-between text-xs text-gray-400 font-mono">
            <span>Mon–Fri: {weekdayShare}%</span>
            <span>Sat–Sun: {weekendShare}%</span>
          </div>
        </div>
      </div>

      {/* Time of Day Breakdown (Morning / Afternoon / Evening / Night) */}
      {timeOfDayBuckets.length > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
          {timeOfDayBuckets.map((bucket) => {
            const meta = TIME_OF_DAY_META[bucket.id] || TIME_OF_DAY_META.morning;
            const BucketIcon = meta.Icon;
            const isPeak = peakBucketId === bucket.id && Number(bucket.count || 0) > 0;
            const share = Number(bucket.share || 0);
            return (
              <div
                key={bucket.id}
                className={`p-3 sm:p-3.5 rounded-xl border min-w-0 space-y-2 transition-colors ${
                  isPeak
                    ? 'bg-purple-500/10 border-purple-500/35'
                    : 'bg-white/[0.025] border-white/[0.07]'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white truncate">
                    <BucketIcon size={13} className={`${meta.color} shrink-0`} aria-hidden="true" />
                    <span className="truncate">{bucket.label}</span>
                  </span>
                  {isPeak && (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wider bg-purple-500/20 text-purple-200 shrink-0">
                      Peak
                    </span>
                  )}
                </div>
                <div className="flex items-baseline justify-between gap-1">
                  <span className="text-base sm:text-lg font-bold font-mono text-white">
                    {share}%
                  </span>
                  <span className="text-[11px] font-mono text-gray-400">
                    {Number(bucket.count || 0).toLocaleString()}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-white/5 overflow-hidden">
                  <div
                    className={`h-full rounded-full bg-gradient-to-r ${meta.bar} transition-all duration-300`}
                    style={{ width: `${Math.max(share, bucket.count > 0 ? 4 : 0)}%` }}
                  />
                </div>
                <p className="text-[10px] text-gray-500 truncate">{bucket.range}</p>
              </div>
            );
          })}
        </div>
      )}

      {/* 7x24 Heatmap Matrix */}
      <div className="p-4 sm:p-5 rounded-2xl bg-white/[0.02] border border-white/10 space-y-3 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-white">7 × 24 Click Activity Heatmap</h4>
            <p className="text-xs text-gray-400">
              Hover or tap any slot to inspect exact volume ({tz})
            </p>
          </div>
          <div
            aria-live="polite"
            className="px-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-xs text-gray-200 font-mono self-start sm:self-auto"
          >
            {displayCell ? (
              <>
                <span className="text-blue-300 font-semibold">
                  {DAYS[displayCell.day].short}
                </span>{' '}
                · {formatHourRange(displayCell.hour)} ·{' '}
                <strong className="text-white">
                  {displayCell.count.toLocaleString()} click{displayCell.count === 1 ? '' : 's'}
                </strong>
              </>
            ) : (
              <span className="text-gray-500">No clicks recorded in period</span>
            )}
          </div>
        </div>

        {/* Horizontally scrollable inner grid — zero page overflow on mobile */}
        <div className="overflow-x-auto pb-1">
          <div className="min-w-[560px] space-y-1.5">
            {/* Hour Column Headers */}
            <div className="grid grid-cols-[44px_repeat(24,minmax(0,1fr))] gap-1 items-center text-[10px] text-gray-500 font-mono">
              <span />
              {HOURS.map((h) => (
                <span key={h} className="text-center">
                  {h % 3 === 0 ? formatHourShort(h) : ''}
                </span>
              ))}
            </div>

            {/* Day Rows */}
            {DAYS.map((dayObj) => (
              <div
                key={dayObj.idx}
                className="grid grid-cols-[44px_repeat(24,minmax(0,1fr))] gap-1 items-center"
              >
                <span className="text-[11px] font-medium text-gray-400 pr-1">{dayObj.short}</span>
                {HOURS.map((h) => {
                  const count = countMap.get(`${dayObj.idx}:${h}`) || 0;
                  const isPeak =
                    peakSlot && peakSlot.day === dayObj.idx && peakSlot.hour === h && count > 0;
                  const isSelected =
                    activeCell && activeCell.day === dayObj.idx && activeCell.hour === h;
                  const label = `${dayObj.full} ${formatHourRange(h)}: ${count} click${
                    count === 1 ? '' : 's'
                  }`;

                  return (
                    <button
                      key={h}
                      type="button"
                      title={label}
                      aria-label={label}
                      onMouseEnter={() => setActiveCell({ day: dayObj.idx, hour: h, count })}
                      onFocus={() => setActiveCell({ day: dayObj.idx, hour: h, count })}
                      onClick={() => setActiveCell({ day: dayObj.idx, hour: h, count })}
                      className={`h-6 rounded-[5px] border transition-transform hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${getIntensityClass(
                        count,
                        maxCount
                      )} ${isPeak ? 'ring-1 ring-amber-300/80' : ''} ${
                        isSelected ? 'scale-110 ring-2 ring-white/80' : ''
                      }`}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        {/* Intensity Scale Legend */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-gray-500">
          <span>Gold border marks your #1 peak engagement slot</span>
          <div className="flex items-center gap-1.5">
            <span>Less</span>
            <span className="w-3.5 h-3.5 rounded bg-white/[0.04] border border-white/10" />
            <span className="w-3.5 h-3.5 rounded bg-blue-500/25 border border-blue-400/15" />
            <span className="w-3.5 h-3.5 rounded bg-blue-500/55 border border-blue-400/30" />
            <span className="w-3.5 h-3.5 rounded bg-blue-500 border border-blue-400/50" />
            <span className="w-3.5 h-3.5 rounded bg-violet-500 border border-violet-300/60" />
            <span>More</span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ActivityHeatmap;
