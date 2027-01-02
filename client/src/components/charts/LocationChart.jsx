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

const CONTINENT_NAMES = {
  AF: 'Africa',
  AN: 'Antarctica',
  AS: 'Asia',
  EU: 'Europe',
  NA: 'North America',
  OC: 'Oceania',
  SA: 'South America',
};

let regionDisplayNames = null;
try {
  if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
    regionDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });
  }
} catch {
  regionDisplayNames = null;
}

const extractSafeString = (val) => {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed && trimmed !== '[object Object]' ? trimmed : null;
  }
  if (val && typeof val === 'object') {
    return (
      extractSafeString(val.region) ||
      extractSafeString(val.city) ||
      extractSafeString(val.country) ||
      extractSafeString(val.name) ||
      null
    );
  }
  return null;
};

const formatLocationLabel = (raw, mode = 'country') => {
  const str = extractSafeString(raw);
  if (!str || str === 'Unknown') return 'Unknown';
  if (mode === 'continent' && CONTINENT_NAMES[str.toUpperCase()]) {
    return CONTINENT_NAMES[str.toUpperCase()];
  }
  if (mode === 'country' && /^[A-Z]{2}$/.test(str) && regionDisplayNames) {
    try {
      const resolved = regionDisplayNames.of(str);
      if (resolved && resolved !== str) return resolved;
    } catch {
      // Fallback to raw code
    }
  }
  return str;
};

const CustomTooltip = ({ active, payload, total }) => {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0]?.payload;
  const count = Number(item?.count || 0);
  const pct =
    typeof item?.share === 'number'
      ? item.share
      : total > 0
        ? Math.round((count / total) * 1000) / 10
        : 0;

  return (
    <div
      className="rounded-xl px-3 py-2 text-xs shadow-2xl backdrop-blur-xl"
      style={{
        backgroundColor: 'rgba(10, 15, 28, 0.94)',
        border: '1px solid rgba(255, 255, 255, 0.12)',
      }}
    >
      <p className="font-semibold text-white">{item?.label || 'Unknown'}</p>
      {item?.sublabel && <p className="text-[11px] text-gray-400">{item.sublabel}</p>}
      <p className="text-emerald-300 font-mono mt-0.5">
        {count.toLocaleString()} click{count === 1 ? '' : 's'}{' '}
        <span className="text-gray-400">({pct}%)</span>
      </p>
    </div>
  );
};

const LocationChart = ({
  data = [],
  emptyMessage = 'No location data available yet',
  barColor = '#34d399',
  formatCountryCode = true,
  labelMode = null,
  height = 280,
}) => {
  const mode = labelMode || (formatCountryCode ? 'country' : 'raw');

  const normalized = Array.isArray(data)
    ? data
        .map((entry) => {
          const rawId =
            extractSafeString(entry?._id) ||
            extractSafeString(entry?.region) ||
            extractSafeString(entry?.city) ||
            extractSafeString(entry?.country);
          if (!rawId) return null;
          const label = formatLocationLabel(rawId, mode);
          const safeCountry = extractSafeString(entry?.country);
          const sublabel =
            safeCountry && (extractSafeString(entry?.city) || extractSafeString(entry?.region)) && safeCountry !== 'Unknown'
              ? formatLocationLabel(safeCountry, 'country')
              : null;
          return {
            rawId,
            label,
            shortLabel: label.length > 15 ? `${label.slice(0, 14)}…` : label,
            sublabel,
            count: Number(entry.count || 0),
            share: typeof entry.share === 'number' ? entry.share : undefined,
          };
        })
        .filter((entry) => entry && entry.count > 0)
        .slice(0, 10)
    : [];

  if (normalized.length === 0) {
    return (
      <div className="h-56 flex items-center justify-center text-sm text-gray-500 text-center px-4">
        {emptyMessage}
      </div>
    );
  }

  const total = normalized.reduce((sum, item) => sum + item.count, 0);
  const dynamicHeight = Math.max(height, normalized.length * 32 + 24);

  return (
    <div className="w-full min-w-0" style={{ height: Math.min(dynamicHeight, 360) }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={normalized}
          layout="vertical"
          margin={{ top: 4, right: 20, left: 4, bottom: 4 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.12)" horizontal={false} />
          <XAxis type="number" hide />
          <YAxis
            dataKey="shortLabel"
            type="category"
            width={106}
            tick={{ fill: '#cbd5e1', fontSize: 12 }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            cursor={{ fill: 'rgba(255, 255, 255, 0.04)' }}
            content={<CustomTooltip total={total} />}
          />
          <Bar dataKey="count" radius={[0, 6, 6, 0]} barSize={18}>
            {normalized.map((entry, index) => (
              <Cell
                key={`${entry.rawId}-${index}`}
                fill={barColor}
                fillOpacity={Math.max(0.42, 1 - index * 0.06)}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
};

export default LocationChart;
