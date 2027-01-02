import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';

const DEFAULT_COLORS = [
  '#60a5fa',
  '#a78bfa',
  '#34d399',
  '#f472b6',
  '#fbbf24',
  '#38bdf8',
  '#fb923c',
  '#94a3b8',
];

const CustomTooltip = ({ active, payload, total }) => {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0];
  const value = Number(item?.value || 0);
  const precomputedShare = item?.payload?.share;
  const pct =
    typeof precomputedShare === 'number'
      ? precomputedShare
      : total > 0
        ? Math.round((value / total) * 1000) / 10
        : 0;

  return (
    <div
      className="rounded-xl px-3 py-2 text-xs shadow-2xl backdrop-blur-xl"
      style={{
        backgroundColor: 'rgba(10, 15, 28, 0.94)',
        border: '1px solid rgba(255, 255, 255, 0.12)',
      }}
    >
      <p className="font-semibold text-white">{item?.name || 'Unknown'}</p>
      <p className="text-gray-300 font-mono mt-0.5">
        {value.toLocaleString()} <span className="text-gray-400">({pct}%)</span>
      </p>
    </div>
  );
};

const extractSafeLabel = (val) => {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed && trimmed !== '[object Object]' ? trimmed : null;
  }
  return null;
};

const DeviceChart = ({
  data = [],
  emptyMessage = 'No data available yet',
  colors = DEFAULT_COLORS,
  height = 200,
  showBreakdown = true,
  centerLabel = 'clicks',
}) => {
  const normalized = Array.isArray(data)
    ? data
        .map((entry) => ({
          name: extractSafeLabel(entry?._id) || extractSafeLabel(entry?.name) || 'Unknown',
          count: Number(entry.count || 0),
          share: typeof entry.share === 'number' ? entry.share : undefined,
        }))
        .filter((entry) => entry.count > 0)
    : [];

  if (normalized.length === 0) {
    return (
      <div className="h-48 flex items-center justify-center text-sm text-gray-500 text-center px-3">
        {emptyMessage}
      </div>
    );
  }

  const total = normalized.reduce((sum, item) => sum + item.count, 0);

  return (
    <div className="w-full min-w-0 space-y-4">
      <div className="relative w-full min-w-0" style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={normalized}
              cx="50%"
              cy="50%"
              innerRadius="56%"
              outerRadius="82%"
              paddingAngle={normalized.length > 1 ? 3 : 0}
              cornerRadius={4}
              dataKey="count"
              nameKey="name"
              stroke="none"
            >
              {normalized.map((entry, index) => (
                <Cell
                  key={`${entry.name}-${index}`}
                  fill={colors[index % colors.length]}
                  stroke="none"
                />
              ))}
            </Pie>
            <Tooltip content={<CustomTooltip total={total} />} />
          </PieChart>
        </ResponsiveContainer>
        {/* Center Total Overlay */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-lg font-bold text-white leading-tight">
            {total.toLocaleString()}
          </span>
          <span className="text-[11px] text-gray-400">{centerLabel}</span>
        </div>
      </div>

      {showBreakdown && (
        <div className="space-y-2">
          {normalized.slice(0, 6).map((item, index) => {
            const pct =
              typeof item.share === 'number'
                ? item.share
                : total > 0
                  ? Math.round((item.count / total) * 1000) / 10
                  : 0;
            const color = colors[index % colors.length];
            return (
              <div key={`${item.name}-${index}`} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-2 min-w-0 text-gray-200">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: color }}
                    />
                    <span className="truncate">{item.name}</span>
                  </span>
                  <span className="font-mono text-gray-400 shrink-0">
                    {item.count.toLocaleString()} ({pct}%)
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-white/5 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${Math.max(pct, item.count > 0 ? 2 : 0)}%`,
                      backgroundColor: color,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default DeviceChart;
