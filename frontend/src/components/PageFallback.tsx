import React from 'react';
import { useDelayedLoading } from '../hooks/useDelayedLoading';

export const PageFallback: React.FC = () => {
  const { showLoading } = useDelayedLoading(true, 150);

  if (!showLoading) {
    return null; // Zero flicker for cached/fast route transitions under 150ms
  }

  return (
    <div className="w-full space-y-4 p-2 sm:p-4 animate-pulse">
      {/* Header skeleton */}
      <div className="bg-surface-card border border-border-subtle rounded-xl p-4 flex items-center justify-between gap-4">
        <div className="space-y-2 flex-1">
          <div className="h-3 w-28 bg-slate-200 dark:bg-slate-700 rounded" />
          <div className="h-5 w-52 bg-slate-200 dark:bg-slate-700 rounded" />
        </div>
        <div className="h-8 w-24 bg-slate-200 dark:bg-slate-700 rounded-lg hidden sm:block" />
      </div>

      {/* KPI Cards skeleton */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="bg-surface-card border border-border-subtle rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="h-3 w-20 bg-slate-200 dark:bg-slate-700 rounded" />
              <div className="w-7 h-7 bg-slate-200 dark:bg-slate-700 rounded-lg" />
            </div>
            <div className="h-6 w-16 bg-slate-200 dark:bg-slate-700 rounded" />
          </div>
        ))}
      </div>

      {/* Main Content / Table skeleton */}
      <div className="bg-surface-card border border-border-subtle rounded-xl p-4 space-y-3">
        <div className="h-4 w-40 bg-slate-200 dark:bg-slate-700 rounded" />
        {[0, 1, 2, 3, 4].map((row) => (
          <div key={row} className="h-10 w-full bg-slate-100 dark:bg-slate-800/70 rounded-lg" />
        ))}
      </div>
    </div>
  );
};
