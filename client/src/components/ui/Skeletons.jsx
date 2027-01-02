import React from 'react';

export const LinkCardSkeleton = () => (
  <div className="rounded-2xl border border-white/10 bg-white/5 p-4 mb-4 animate-pulse">
    <div className="flex flex-col lg:flex-row lg:items-start gap-4">
      {/* QR Code Skeleton */}
      <div className="w-[72px] h-[72px] sm:w-[96px] sm:h-[96px] bg-white/10 rounded-xl shrink-0 self-center lg:self-start"></div>

      {/* Link Info Skeleton */}
      <div className="flex-1 space-y-3 w-full">
        {/* Title */}
        <div className="h-6 bg-white/10 rounded-lg w-1/3"></div>
        {/* Original URL */}
        <div className="h-4 bg-white/5 rounded-lg w-2/3"></div>
        {/* Short URL / Badges */}
        <div className="flex items-center gap-2 pt-2">
          <div className="h-5 bg-white/10 rounded-lg w-1/4"></div>
          <div className="h-5 bg-white/5 rounded-full w-16"></div>
          <div className="h-5 bg-white/5 rounded-full w-16"></div>
        </div>
      </div>

      {/* Action Buttons Skeleton */}
      <div className="flex flex-row lg:flex-col gap-2 shrink-0 self-center lg:self-start mt-4 lg:mt-0">
        <div className="h-9 w-24 bg-white/10 rounded-lg"></div>
        <div className="h-9 w-9 bg-white/5 rounded-lg hidden lg:block"></div>
        <div className="h-9 w-9 bg-white/5 rounded-lg hidden lg:block"></div>
      </div>
    </div>
  </div>
);

export const DashboardSkeleton = () => (
  <div className="space-y-6 w-full">
    {/* Header Skeleton */}
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <div className="space-y-2">
          <div className="h-8 bg-white/10 rounded-lg w-48 animate-pulse"></div>
          <div className="h-4 bg-white/5 rounded-lg w-32 animate-pulse"></div>
        </div>
        <div className="flex gap-2">
          <div className="h-10 w-24 bg-white/10 rounded-xl animate-pulse"></div>
          <div className="h-10 w-24 bg-white/10 rounded-xl animate-pulse"></div>
        </div>
      </div>
    </div>
    
    {/* Stats Block Skeleton */}
    <div className="p-4 rounded-xl border border-white/10 bg-white/5 h-24 animate-pulse w-full"></div>

    {/* Search & Action Row Skeleton */}
    <div className="flex items-center justify-between w-full">
      <div className="h-12 w-full sm:max-w-md bg-white/10 rounded-xl animate-pulse"></div>
    </div>

    {/* Links List Skeletons */}
    <div className="mt-6">
      <LinkCardSkeleton />
      <LinkCardSkeleton />
      <LinkCardSkeleton />
      <LinkCardSkeleton />
    </div>
  </div>
);

export const OverviewSkeleton = () => (
  <div className="space-y-8" aria-busy="true" aria-live="polite">
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="space-y-2">
        <div className="skeleton h-8 w-56 rounded-lg animate-pulse" />
        <div className="skeleton h-4 w-72 rounded-lg animate-pulse" />
      </div>
      <div className="skeleton h-12 w-44 rounded-xl animate-pulse" />
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-3 animate-pulse"
        >
          <div className="flex items-center gap-3">
            <div className="skeleton h-9 w-9 rounded-lg" />
            <div className="skeleton h-4 w-24 rounded-md" />
          </div>
          <div className="skeleton h-9 w-20 rounded-lg" />
          <div className="skeleton h-3 w-28 rounded-md" />
        </div>
      ))}
    </div>
    <div className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-4 animate-pulse">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="skeleton h-9 w-9 rounded-lg" />
          <div className="space-y-1.5">
            <div className="skeleton h-5 w-32 rounded-md" />
            <div className="skeleton h-3.5 w-40 rounded-md" />
          </div>
        </div>
        <div className="skeleton h-9 w-24 rounded-xl" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-2">
          <div className="skeleton h-4 w-full rounded-md" />
          <div className="skeleton h-2 w-full rounded-full" />
        </div>
        <div className="space-y-2">
          <div className="skeleton h-4 w-full rounded-md" />
          <div className="skeleton h-2 w-full rounded-full" />
        </div>
      </div>
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {[0, 1].map((col) => (
        <div
          key={col}
          className="rounded-2xl border border-white/10 bg-white/5 p-5 space-y-4 animate-pulse"
        >
          <div className="flex items-center justify-between border-b border-white/5 pb-4">
            <div className="skeleton h-5 w-32 rounded-md" />
            <div className="skeleton h-4 w-16 rounded-md" />
          </div>
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="flex items-center justify-between py-2">
              <div className="space-y-2 flex-1 pr-4">
                <div className="skeleton h-4 w-1/3 rounded-md" />
                <div className="skeleton h-3 w-2/3 rounded-md" />
              </div>
              <div className="skeleton h-6 w-16 rounded-lg" />
            </div>
          ))}
        </div>
      ))}
    </div>
    <span className="sr-only">Loading dashboard overview…</span>
  </div>
);

export const AnalyticsSkeleton = () => (
  <div className="space-y-6 pb-10 min-w-0 max-w-full overflow-x-clip" aria-busy="true" aria-live="polite">
    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 animate-pulse">
      <div className="space-y-2.5">
        <div className="skeleton h-4 w-32 rounded-md" />
        <div className="skeleton h-8 w-64 max-w-full rounded-lg" />
        <div className="skeleton h-4 w-72 max-w-full rounded-md" />
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="skeleton h-10 w-56 rounded-xl" />
        <div className="skeleton h-10 w-36 rounded-xl" />
        <div className="skeleton h-10 w-28 rounded-xl" />
      </div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3 animate-pulse">
      <div className="flex gap-1.5">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="skeleton h-9 w-12 rounded-lg" />
        ))}
      </div>
      <div className="flex gap-2">
        <div className="skeleton h-9 w-32 rounded-xl" />
        <div className="skeleton h-9 w-24 rounded-xl" />
      </div>
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="rounded-2xl border border-white/10 bg-white/5 p-5 space-y-3 animate-pulse"
        >
          <div className="flex items-center justify-between">
            <div className="skeleton h-4 w-24 rounded-md" />
            <div className="skeleton h-8 w-8 rounded-lg" />
          </div>
          <div className="skeleton h-8 w-20 rounded-lg" />
          <div className="skeleton h-3 w-32 rounded-md" />
        </div>
      ))}
    </div>
    <div className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-4 animate-pulse">
      <div className="skeleton h-5 w-44 rounded-md" />
      <div className="skeleton h-64 w-full rounded-xl" />
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {[0, 1].map((i) => (
        <div
          key={i}
          className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-4 animate-pulse"
        >
          <div className="skeleton h-5 w-40 rounded-md" />
          <div className="skeleton h-56 w-full rounded-xl" />
        </div>
      ))}
    </div>
    <span className="sr-only">Loading analytics…</span>
  </div>
);

export const SettingsSkeleton = () => (
  <div className="space-y-6 max-w-full" aria-busy="true" aria-live="polite">
    <div className="space-y-2 animate-pulse">
      <div className="skeleton h-8 w-36 rounded-lg" />
      <div className="skeleton h-4 w-72 rounded-md" />
    </div>
    <div className="flex gap-3 border-b border-white/10 pb-3 animate-pulse">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="skeleton h-9 w-24 rounded-lg" />
      ))}
    </div>
    <div className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-6 animate-pulse">
      <div className="flex items-center gap-4">
        <div className="skeleton h-16 w-16 rounded-full shrink-0" />
        <div className="space-y-2 flex-1">
          <div className="skeleton h-5 w-44 rounded-md" />
          <div className="skeleton h-4 w-56 rounded-md" />
        </div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="space-y-2">
            <div className="skeleton h-3.5 w-24 rounded-md" />
            <div className="skeleton h-11 w-full rounded-xl" />
          </div>
        ))}
      </div>
      <div className="skeleton h-11 w-36 rounded-xl" />
    </div>
    <span className="sr-only">Loading account settings…</span>
  </div>
);

export const BioSettingsSkeleton = () => (
  <div className="space-y-6" aria-busy="true" aria-live="polite">
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 animate-pulse">
      <div className="space-y-2">
        <div className="skeleton h-8 w-48 rounded-lg" />
        <div className="skeleton h-4 w-64 rounded-md" />
      </div>
      <div className="flex gap-2">
        <div className="skeleton h-10 w-28 rounded-xl" />
        <div className="skeleton h-10 w-32 rounded-xl" />
      </div>
    </div>
    <div className="rounded-2xl border border-white/10 bg-white/5 p-5 animate-pulse">
      <div className="skeleton h-12 w-full rounded-xl" />
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 animate-pulse">
      <div className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-4">
        <div className="skeleton h-5 w-36 rounded-md" />
        <div className="skeleton h-11 w-full rounded-xl" />
        <div className="skeleton h-24 w-full rounded-xl" />
      </div>
      <div className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-4">
        <div className="skeleton h-5 w-32 rounded-md" />
        <div className="grid grid-cols-3 gap-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="skeleton h-16 rounded-xl" />
          ))}
        </div>
      </div>
    </div>
    <div className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-3 animate-pulse">
      <div className="skeleton h-5 w-40 rounded-md" />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-12 rounded-xl" />
        ))}
      </div>
    </div>
    <span className="sr-only">Loading bio settings…</span>
  </div>
);

export const PublicProfileSkeleton = () => (
  <div
    className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-16"
    aria-busy="true"
    aria-live="polite"
  >
    <div className="max-w-lg mx-auto flex flex-col items-center space-y-6 animate-pulse">
      <div className="skeleton h-28 w-28 rounded-full" />
      <div className="space-y-2.5 flex flex-col items-center w-full">
        <div className="skeleton h-7 w-44 rounded-lg" />
        <div className="skeleton h-4 w-28 rounded-md" />
        <div className="skeleton h-4 w-64 rounded-md" />
      </div>
      <div className="flex items-center gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-10 w-10 rounded-full" />
        ))}
      </div>
      <div className="w-full space-y-3 pt-2">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-16 w-full rounded-2xl border border-white/10 bg-white/5 skeleton"
          />
        ))}
      </div>
    </div>
    <span className="sr-only">Loading profile…</span>
  </div>
);

export const PricingSkeleton = () => (
  <div
    className="min-h-screen bg-gray-950 text-white py-20 px-4 sm:px-6 lg:px-8"
    aria-busy="true"
    aria-live="polite"
  >
    <div className="max-w-7xl mx-auto space-y-12 animate-pulse">
      <div className="flex flex-col items-center space-y-4">
        <div className="skeleton h-11 w-96 max-w-full rounded-xl" />
        <div className="skeleton h-5 w-[28rem] max-w-full rounded-lg" />
        <div className="skeleton h-12 w-80 max-w-full rounded-xl mt-4" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className={`rounded-3xl border bg-gray-900/50 p-8 space-y-6 ${
              i === 1 ? 'border-blue-500/30 md:scale-105' : 'border-white/10'
            }`}
          >
            <div className="space-y-2">
              <div className="skeleton h-6 w-28 rounded-md" />
              <div className="skeleton h-4 w-44 rounded-md" />
            </div>
            <div className="skeleton h-10 w-32 rounded-lg" />
            <div className="skeleton h-12 w-full rounded-xl" />
            <div className="space-y-3 pt-2">
              {[0, 1, 2, 3, 4, 5].map((row) => (
                <div key={row} className="skeleton h-4 w-full rounded-md" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
    <span className="sr-only">Loading pricing plans…</span>
  </div>
);

export const RoadmapSkeleton = () => (
  <div className="flex gap-6 overflow-x-auto pb-8 animate-pulse" aria-busy="true" aria-live="polite">
    {[0, 1, 2].map((col) => (
      <div
        key={col}
        className="flex-none w-[320px] sm:w-[350px] rounded-3xl border border-white/5 bg-gray-900/30 p-4 space-y-4"
      >
        <div className="flex items-center justify-between p-3 rounded-2xl border border-white/10 bg-white/5">
          <div className="space-y-1.5">
            <div className="skeleton h-5 w-28 rounded-md" />
            <div className="skeleton h-3 w-36 rounded-md" />
          </div>
          <div className="skeleton h-6 w-8 rounded-full" />
        </div>
        {[0, 1, 2].map((card) => (
          <div
            key={card}
            className="rounded-2xl border border-white/10 bg-gray-900/60 p-5 space-y-3"
          >
            <div className="flex items-center gap-3">
              <div className="skeleton h-8 w-8 rounded-xl shrink-0" />
              <div className="skeleton h-5 w-3/4 rounded-md" />
            </div>
            <div className="skeleton h-3.5 w-full rounded-md" />
            <div className="skeleton h-3.5 w-2/3 rounded-md" />
            <div className="flex items-center justify-between pt-3 border-t border-white/5">
              <div className="skeleton h-7 w-14 rounded-lg" />
              <div className="skeleton h-5 w-20 rounded-md" />
            </div>
          </div>
        ))}
      </div>
    ))}
    <span className="sr-only">Loading roadmap…</span>
  </div>
);

export const ChangelogSkeleton = () => (
  <div className="space-y-8 sm:pl-20 animate-pulse" aria-busy="true" aria-live="polite">
    {[0, 1, 2].map((i) => (
      <div
        key={i}
        className="rounded-2xl border border-white/10 bg-gray-900/50 p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="skeleton h-7 w-20 rounded-full" />
            <div className="skeleton h-6 w-48 rounded-lg" />
          </div>
          <div className="skeleton h-4 w-24 rounded-md" />
        </div>
        <div className="skeleton h-4 w-3/4 rounded-md" />
        <div className="space-y-2.5 pt-2">
          {[0, 1, 2].map((line) => (
            <div key={line} className="flex items-center gap-3">
              <div className="skeleton h-5 w-16 rounded-md shrink-0" />
              <div className="skeleton h-4 w-full rounded-md" />
            </div>
          ))}
        </div>
      </div>
    ))}
    <span className="sr-only">Loading changelog…</span>
  </div>
);

export const AdminOverviewSkeleton = () => (
  <div className="space-y-6 animate-pulse" aria-busy="true" aria-live="polite">
    <div className="flex items-center justify-between">
      <div className="space-y-2">
        <div className="skeleton h-9 w-40 rounded-lg" />
        <div className="skeleton h-4 w-64 rounded-md" />
      </div>
      <div className="skeleton h-9 w-32 rounded-full" />
    </div>
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
      <div className="md:col-span-2 rounded-2xl border border-white/10 bg-white/5 p-6 min-h-[200px] flex items-center gap-5">
        <div className="skeleton h-16 w-16 rounded-2xl shrink-0" />
        <div className="space-y-3 flex-1">
          <div className="skeleton h-7 w-44 rounded-lg" />
          <div className="skeleton h-4 w-56 rounded-md" />
        </div>
      </div>
      {[0, 1, 2].map((i) => (
        <div key={i} className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-4">
          <div className="skeleton h-4 w-28 rounded-md" />
          <div className="skeleton h-10 w-24 rounded-lg" />
        </div>
      ))}
      <div className="md:col-span-2 rounded-2xl border border-white/10 bg-white/5 p-6 space-y-3 min-h-[260px]">
        <div className="skeleton h-5 w-32 rounded-md mb-4" />
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="flex items-center justify-between py-2">
            <div className="flex items-center gap-3">
              <div className="skeleton h-8 w-8 rounded-full" />
              <div className="space-y-1.5">
                <div className="skeleton h-4 w-36 rounded-md" />
                <div className="skeleton h-3 w-44 rounded-md" />
              </div>
            </div>
            <div className="skeleton h-5 w-16 rounded-md" />
          </div>
        ))}
      </div>
      <div className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-3">
        <div className="skeleton h-5 w-28 rounded-md" />
        <div className="grid grid-cols-2 gap-3 pt-2">
          <div className="skeleton h-20 rounded-xl" />
          <div className="skeleton h-20 rounded-xl" />
        </div>
      </div>
    </div>
    <span className="sr-only">Loading admin overview…</span>
  </div>
);

export const AdminTableSkeleton = ({ rows = 6, columns = 8, variant = 'full' }) => {
  if (variant === 'rows') {
    return (
      <>
        {Array.from({ length: rows }).map((_, rowIdx) => (
          <tr key={rowIdx} className="animate-pulse">
            {Array.from({ length: columns }).map((__, colIdx) => (
              <td key={colIdx} className="p-4">
                <div
                  className={`skeleton h-4 rounded-md ${
                    colIdx === 0 ? 'w-32' : colIdx === columns - 1 ? 'w-8 ml-auto' : 'w-20'
                  }`}
                />
              </td>
            ))}
          </tr>
        ))}
      </>
    );
  }

  if (variant === 'cards') {
    return (
      <div className="space-y-4 animate-pulse" aria-busy="true" aria-live="polite">
        {Array.from({ length: Math.min(rows, 4) }).map((_, i) => (
          <div
            key={i}
            className="rounded-xl border border-white/10 bg-white/5 p-4 space-y-3"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="skeleton h-10 w-10 rounded-full" />
                <div className="space-y-1.5">
                  <div className="skeleton h-4 w-32 rounded-md" />
                  <div className="skeleton h-3 w-44 rounded-md" />
                </div>
              </div>
              <div className="skeleton h-7 w-7 rounded-lg" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="skeleton h-12 rounded-lg" />
              <div className="skeleton h-12 rounded-lg" />
            </div>
          </div>
        ))}
        <span className="sr-only">Loading table items…</span>
      </div>
    );
  }

  return (
    <div className="space-y-4 animate-pulse" aria-busy="true" aria-live="polite">
      <div className="rounded-2xl border border-white/10 bg-white/5 overflow-hidden">
        <div className="h-12 border-b border-white/10 bg-white/5" />
        <div className="divide-y divide-white/5 p-4 space-y-3">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="flex items-center gap-4 pt-3 first:pt-0">
              <div className="skeleton h-8 w-8 rounded-full shrink-0" />
              <div className="skeleton h-4 flex-1 rounded-md" />
              <div className="skeleton h-4 w-24 rounded-md hidden sm:block" />
              <div className="skeleton h-4 w-20 rounded-md" />
            </div>
          ))}
        </div>
      </div>
      <span className="sr-only">Loading records…</span>
    </div>
  );
};

export const AdminSubscriptionsSkeleton = () => (
  <div className="space-y-8 animate-pulse" aria-busy="true" aria-live="polite">
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="space-y-2">
        <div className="skeleton h-9 w-48 rounded-lg" />
        <div className="skeleton h-4 w-72 rounded-md" />
      </div>
      <div className="skeleton h-11 w-40 rounded-xl" />
    </div>
    <div className="flex gap-2 border-b border-white/10 pb-2">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="skeleton h-10 w-28 rounded-t-lg" />
      ))}
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="rounded-2xl border border-white/10 bg-white/5 p-5 space-y-3">
          <div className="skeleton h-4 w-28 rounded-md" />
          <div className="skeleton h-9 w-24 rounded-lg" />
          <div className="skeleton h-3 w-36 rounded-md" />
        </div>
      ))}
    </div>
    <AdminTableSkeleton rows={5} />
    <span className="sr-only">Loading subscriptions…</span>
  </div>
);

export const AdminMonitoringSkeleton = () => (
  <div className="space-y-6 animate-pulse" aria-busy="true" aria-live="polite">
    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
      {[0, 1, 2].map((i) => (
        <div key={i} className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="skeleton h-5 w-28 rounded-md" />
            <div className="skeleton h-5 w-5 rounded-full" />
          </div>
          <div className="skeleton h-7 w-32 rounded-lg" />
          <div className="skeleton h-2 w-full rounded-full" />
        </div>
      ))}
    </div>
    <div className="rounded-2xl border border-white/10 bg-white/5 p-6 space-y-3">
      <div className="skeleton h-5 w-40 rounded-md" />
      <div className="skeleton h-40 w-full rounded-xl" />
    </div>
    <span className="sr-only">Loading system health metrics…</span>
  </div>
);
