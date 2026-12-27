export const GlobalLoadingFallback = ({ text = 'Loading...' }) => (
  <div
    className="min-h-[70dvh] w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-6 animate-fade-in"
    role="status"
    aria-live="polite"
  >
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="space-y-2.5">
        <div className="skeleton h-8 w-52 rounded-xl bg-white/5" />
        <div className="skeleton h-4 w-72 max-w-full rounded-lg bg-white/5" />
      </div>
      <div className="skeleton h-10 w-32 rounded-xl bg-white/5" />
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      {[1, 2, 3, 4].map((n) => (
        <div key={n} className="glass-dark rounded-2xl border border-white/5 p-5 space-y-3">
          <div className="skeleton h-4 w-24 rounded bg-white/5" />
          <div className="skeleton h-8 w-20 rounded-lg bg-white/5" />
        </div>
      ))}
    </div>
    <div className="glass-dark rounded-2xl border border-white/5 p-6 space-y-4">
      {[1, 2, 3].map((n) => (
        <div key={n} className="skeleton h-12 w-full rounded-xl bg-white/5" />
      ))}
    </div>
    <span className="sr-only">{text}</span>
  </div>
);

export const DashboardLoadingFallback = ({ text = 'Loading...' }) => (
  <div className="w-full space-y-5 py-2 animate-fade-in" role="status" aria-live="polite">
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
      {[1, 2, 3].map((n) => (
        <div key={n} className="glass-dark rounded-2xl border border-white/5 p-5 space-y-3">
          <div className="skeleton h-4 w-24 rounded bg-white/5" />
          <div className="skeleton h-7 w-16 rounded-lg bg-white/5" />
        </div>
      ))}
    </div>
    <div className="glass-dark rounded-2xl border border-white/5 p-5 space-y-3">
      {[1, 2, 3].map((n) => (
        <div key={n} className="skeleton h-11 w-full rounded-xl bg-white/5" />
      ))}
    </div>
    <span className="sr-only">{text}</span>
  </div>
);
