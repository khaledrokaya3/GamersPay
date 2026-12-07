import { RotateCcw, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Button } from './button';

export function Mark({ className }: { className?: string }) {
  return (
    <img
      src="/icons/gamers-pay-logo.png"
      className={cn('h-8 w-8 rounded-xl object-cover', className)}
      alt="GamersPay"
    />
  );
}

export function FullScreenLoader({ label }: { label: string }) {
  return (
    <div
      className="loading-screen grid min-h-dvh place-items-center bg-background px-6"
      role="status"
    >
      <div className="flex w-full max-w-xs flex-col items-center text-center">
        <div className="loading-mark rounded-[1.75rem]">
          <Mark className="h-36 w-40 rounded-2xl object-contain" />
        </div>
        <p className="mt-2 text-xl text-muted-foreground">{label}</p>
        <div className="mt-2 h-1 w-32 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
          <div className="loading-progress h-full w-1/2 rounded-full bg-primary" />
        </div>
      </div>
    </div>
  );
}

export function FullScreenError({
  title,
  action,
  onRetry,
}: {
  title: string;
  action: string;
  onRetry: () => void;
}) {
  return (
    <div className="grid min-h-dvh place-items-center bg-background px-6">
      <div className="max-w-sm text-center">
        <h1 className="text-xl font-semibold">{title}</h1>
        <Button className="mt-4" onClick={onRetry}>
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          {action}
        </Button>
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  body,
  icon: Icon,
}: {
  title: string;
  body: string;
  icon?: LucideIcon;
}) {
  return (
    <div className="rise rounded-2xl border border-dashed border-slate-800/80 bg-[#0a0f1d]/80 px-5 py-10 text-center shadow-lg backdrop-blur-sm">
      {Icon ? (
        <span className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-purple-950/60 border border-purple-500/30 text-purple-400 shadow-[0_0_15px_rgba(168,85,247,0.25)]">
          <Icon className="h-6 w-6" aria-hidden="true" />
        </span>
      ) : null}
      <h2 className="text-lg font-semibold text-white">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm text-slate-400">{body}</p>
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div className={cn('animate-pulse rounded-lg bg-[#141c30]', className)} aria-hidden="true" />
  );
}

export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="grid gap-2" role="status">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="panel space-y-3 bg-[#0a0f1d] border border-slate-800/80">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}

export function PageHeader({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon?: LucideIcon;
  children?: ReactNode;
}) {
  return (
    <div className="rise mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-indigo-950/50 pb-4">
      <h1 className="flex items-center gap-3 text-2xl font-bold tracking-tight text-white">
        {Icon ? (
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-purple-950/70 border border-purple-500/40 text-purple-400 shadow-[0_0_15px_rgba(168,85,247,0.3)]">
            <Icon className="h-5 w-5" aria-hidden="true" />
          </span>
        ) : null}
        <span className="bg-gradient-to-r from-white via-slate-100 to-indigo-200 bg-clip-text text-transparent">
          {title}
        </span>
      </h1>
      {children}
    </div>
  );
}
