import { cn } from '../lib/cn';

type CurrencyIconProps = {
  currency: 'HUAWEI' | 'CNY' | 'USD' | 'EGP';
  className?: string;
  title?: string;
};

export function CurrencyIcon({ currency, className, title }: CurrencyIconProps) {
  if (currency === 'HUAWEI') {
    return (
      <img
        src="/icons/huawei.svg"
        alt={title ?? 'Huawei points'}
        className={cn('inline-block object-contain', className)}
      />
    );
  }

  if (currency === 'CNY') {
    return (
      <img
        src="/icons/yuan.svg"
        alt={title ?? 'Chinese Yuan'}
        className={cn('inline-block object-contain', className)}
      />
    );
  }

  return (
    <span
      className={cn('inline-flex items-center justify-center leading-none', className)}
      role="img"
      aria-label={title ?? (currency === 'USD' ? 'United States dollar' : 'Egyptian pound')}
      title={title ?? (currency === 'USD' ? 'United States dollar' : 'Egyptian pound')}
    >
      <img
        src={currency === 'USD' ? '/icons/flag-us.svg' : '/icons/flag-eg.svg'}
        alt=""
        className="h-full w-full object-contain"
      />
    </span>
  );
}
