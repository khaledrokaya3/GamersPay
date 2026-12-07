import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { Check, Pencil, RotateCcw, Trash2, X, type LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';

const buttonVariants = cva(
  'inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500/50 disabled:pointer-events-none disabled:cursor-default disabled:opacity-40 min-h-11 px-4 touch-manipulation transition-all duration-200',
  {
    variants: {
      variant: {
        primary:
          'bg-gradient-to-r from-purple-600 via-indigo-600 to-blue-600 hover:from-purple-500 hover:via-indigo-500 hover:to-blue-500 text-white shadow-[0_0_18px_rgba(139,92,246,0.35)] active:scale-[0.98]',
        secondary:
          'bg-[#10172a] hover:bg-[#18233d] text-slate-200 border border-slate-700/60 hover:border-slate-600 active:scale-[0.98]',
        ghost: 'bg-transparent text-slate-300 hover:bg-slate-800/60 hover:text-white',
        danger:
          'bg-gradient-to-r from-rose-800 to-red-800 hover:from-rose-900 hover:to-red-900 text-white shadow-[0_0_18px_rgba(244,63,94,0.35)] active:scale-[0.98]',
        success:
          'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-[0_0_18px_rgba(16,185,129,0.35)] active:scale-[0.98]',
      },
      size: {
        md: 'h-11',
        lg: 'h-12 px-5 text-base',
        icon: 'h-11 w-11 px-0',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export function Button({
  className,
  variant,
  size,
  asChild,
  type = 'button',
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      className={cn(buttonVariants({ variant, size }), className)}
      type={asChild ? undefined : type}
      {...props}
    />
  );
}

const actionLabels = {
  edit: { icon: Pencil, key: 'common.edit' },
  save: { icon: Check, key: 'common.save' },
  cancel: { icon: X, key: 'common.cancel' },
  close: { icon: X, key: 'common.close' },
  confirm: { icon: Check, key: 'common.confirm' },
  remove: { icon: Trash2, key: 'common.remove' },
  retry: { icon: RotateCcw, key: 'common.retry' },
} as const satisfies Record<string, { icon: LucideIcon; key: string }>;

export function ActionLabel({ kind }: { kind: keyof typeof actionLabels }) {
  const { t } = useTranslation();
  const item = actionLabels[kind];
  const Icon = item.icon;
  return (
    <>
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      {t(item.key)}
    </>
  );
}
