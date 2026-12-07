import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { statusLabel } from './status-label';

const toneOf: Record<string, string> = {
  Completed:
    'bg-emerald-950/70 text-emerald-400 border border-emerald-500/50 shadow-[0_0_10px_rgba(16,185,129,0.25)]',
  Paid: 'bg-emerald-950/70 text-emerald-400 border border-emerald-500/50 shadow-[0_0_10px_rgba(16,185,129,0.25)]',
  InStock:
    'bg-emerald-950/70 text-emerald-400 border border-emerald-500/50 shadow-[0_0_10px_rgba(16,185,129,0.25)]',
  Active:
    'bg-emerald-950/70 text-emerald-400 border border-emerald-500/50 shadow-[0_0_10px_rgba(16,185,129,0.25)]',
  Cancelled:
    'bg-rose-950/70 text-rose-400 border border-rose-500/50 shadow-[0_0_10px_rgba(244,63,94,0.25)]',
  Overdue:
    'bg-rose-950/70 text-rose-400 border border-rose-500/50 shadow-[0_0_10px_rgba(244,63,94,0.25)]',
  expired:
    'bg-rose-950/70 text-rose-400 border border-rose-500/50 shadow-[0_0_10px_rgba(244,63,94,0.25)]',
  Unpaid:
    'bg-rose-950/80 text-rose-400 border border-rose-500/60 shadow-[0_0_10px_rgba(244,63,94,0.25)]',
  PartiallyReturned:
    'bg-amber-950/70 text-amber-400 border border-amber-500/50 shadow-[0_0_10px_rgba(245,158,11,0.25)]',
  PartiallyPaid:
    'bg-amber-950/70 text-amber-400 border border-amber-500/50 shadow-[0_0_10px_rgba(245,158,11,0.25)]',
  Partial:
    'bg-amber-950/70 text-amber-400 border border-amber-500/50 shadow-[0_0_10px_rgba(245,158,11,0.25)]',
  expiring:
    'bg-amber-950/70 text-amber-400 border border-amber-500/50 shadow-[0_0_10px_rgba(245,158,11,0.25)]',
  Pending:
    'bg-amber-950/70 text-amber-400 border border-amber-500/50 shadow-[0_0_10px_rgba(245,158,11,0.25)]',
  Processing:
    'bg-sky-950/70 text-sky-400 border border-sky-500/50 shadow-[0_0_10px_rgba(14,165,233,0.25)]',
  Returned:
    'bg-purple-950/70 text-purple-400 border border-purple-500/50 shadow-[0_0_10px_rgba(168,85,247,0.25)]',
  Open: 'bg-sky-950/70 text-sky-400 border border-sky-500/50 shadow-[0_0_10px_rgba(14,165,233,0.25)]',
  Sold: 'bg-slate-900/80 text-slate-400 border border-slate-700/60',
  Skipped: 'bg-neutral-900/80 text-neutral-400 line-through border border-neutral-700/60',
};

export function StatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn(
        'inline-flex min-h-7 items-center rounded-full px-2.5 text-xs font-semibold',
        toneOf[status] ?? 'bg-secondary text-secondary-foreground',
      )}
    >
      {statusLabel(t, status)}
    </span>
  );
}
