import React from 'react';
import { cn } from '../lib/cn';

export type StatCardTone = 'emerald' | 'rose' | 'sky' | 'amber' | 'purple' | 'orange';

export interface StatCardProps {
  title?: string;
  arabic?: string;
  english?: string;
  subTitle?: string;
  amount?: string | number | null;
  value?: string | number | null;
  unit?: string;
  currency?: string;
  note?: string;
  change?: string | null;
  illustration?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
  tone?: StatCardTone;
  className?: string;
  children?: React.ReactNode;
  onClick?: () => void;
  dir?: 'ltr' | 'rtl' | 'auto';
}
const toneMap: Record<
  StatCardTone,
  {
    border: string;
    glow: string;
    iconBg: string;
    unitColor: string;
    accentColor: string;
  }
> = {
  emerald: {
    border: 'border-emerald-500/35 hover:border-emerald-400/70',
    glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(0,230,118,0.22)]',
    iconBg: 'bg-emerald-500/15 border border-emerald-500/30 text-[#00e676]',
    unitColor: 'text-emerald-400',
    accentColor: 'text-[#00e676]',
  },
  rose: {
    border: 'border-rose-500/35 hover:border-rose-400/70',
    glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(244,63,94,0.22)]',
    iconBg: 'bg-rose-500/15 border border-rose-500/30 text-rose-300',
    unitColor: 'text-rose-400',
    accentColor: 'text-rose-400',
  },
  sky: {
    border: 'border-cyan-500/35 hover:border-cyan-400/70',
    glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(0,210,255,0.22)]',
    iconBg: 'bg-cyan-500/15 border border-cyan-500/30 text-cyan-300',
    unitColor: 'text-cyan-400',
    accentColor: 'text-cyan-400',
  },
  amber: {
    border: 'border-amber-500/35 hover:border-amber-400/70',
    glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_25px_rgba(245,158,11,0.22)]',
    iconBg: 'bg-amber-500/15 border border-amber-500/30 text-amber-300',
    unitColor: 'text-amber-400',
    accentColor: 'text-amber-400',
  },
  purple: {
    border: 'border-purple-500/35 hover:border-purple-400/70',
    glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(139,92,246,0.22)]',
    iconBg: 'bg-purple-500/15 border border-purple-500/30 text-purple-300',
    unitColor: 'text-purple-400',
    accentColor: 'text-purple-400',
  },
  orange: {
    border: 'border-rose-500/35 hover:border-rose-400/70',
    glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(244,63,94,0.22)]',
    iconBg: 'bg-rose-500/15 border border-rose-500/30 text-rose-300',
    unitColor: 'text-rose-400',
    accentColor: 'text-rose-400',
  },
};

export function StatCard({
  title,
  arabic,
  english,
  subTitle,
  amount,
  value,
  unit,
  currency,
  note,
  change,
  illustration,
  icon: Icon,
  tone = 'purple',
  className,
  children,
  onClick,
  dir = 'auto',
}: StatCardProps) {
  const currentTone = toneMap[tone] ?? toneMap.purple;
  const primaryTitle = arabic ?? title;
  const secondaryTitle = english ?? subTitle;
  const displayValue = amount ?? value;
  const displayUnit = currency ?? unit;

  return (
    <article
      onClick={onClick}
      className={cn(
        'group relative flex min-h-[7.5rem] sm:min-h-[9.5rem] flex-col justify-between overflow-hidden rounded-2xl sm:rounded-3xl border bg-gradient-to-br from-[#0c1833]/95 via-[#0a1329]/90 to-[#070e20]/95 p-3 sm:p-5 backdrop-blur-md transition-all duration-300 hover:-translate-y-0.5',
        currentTone.border,
        currentTone.glow,
        className,
      )}
    >
      <div className="flex items-start justify-between gap-1.5 sm:gap-3">
        <div className="min-w-0 space-y-0.5 sm:space-y-1">
          {secondaryTitle ? (
            <p className="truncate text-[9px] sm:text-xs font-black uppercase tracking-wider text-slate-400 leading-tight">
              {secondaryTitle}
            </p>
          ) : null}
          {primaryTitle ? (
            <h3 className="text-xs sm:text-base font-black text-white tracking-wide leading-tight line-clamp-2">
              {primaryTitle}
            </h3>
          ) : null}
        </div>

        {illustration ? (
          <div className="shrink-0 transition-transform duration-300 group-hover:scale-105">
            {illustration}
          </div>
        ) : Icon ? (
          <span
            className={cn(
              'grid h-8 w-8 sm:h-11 sm:w-11 shrink-0 place-items-center rounded-xl sm:rounded-2xl border shadow-inner transition-transform duration-300 group-hover:scale-105',
              currentTone.iconBg,
            )}
          >
            <Icon className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
          </span>
        ) : null}
      </div>

      <div className="mt-2 sm:mt-3">
        {displayValue !== undefined && displayValue !== null ? (
          <p
            className="text-base sm:text-2xl lg:text-3xl font-black text-white tracking-tight tabular-nums drop-shadow-[0_0_12px_rgba(255,255,255,0.2)]"
            dir={dir}
          >
            {displayValue}{' '}
            {displayUnit ? (
              <span className={cn('text-xs sm:text-sm font-bold', currentTone.unitColor)}>
                {displayUnit}
              </span>
            ) : null}
          </p>
        ) : null}

        {children}

        {change != null ? (
          <div className="mt-1 sm:mt-2">
            <span
              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] sm:text-xs font-bold text-[#00e676] shadow-[0_0_10px_rgba(0,230,118,0.2)]"
              dir="ltr"
            >
              ▲ {change}%
            </span>
          </div>
        ) : note ? (
          <p className="mt-1 sm:mt-1.5 text-[10px] sm:text-xs font-medium text-slate-400 line-clamp-2 leading-snug">
            {note}
          </p>
        ) : null}
      </div>
    </article>
  );
}
