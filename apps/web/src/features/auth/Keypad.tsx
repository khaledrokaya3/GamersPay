import { Delete } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { PASSWORD_MAX_LENGTH } from '../../contract';
import { cn } from '../../shared/lib/cn';

interface KeypadProps {
  value: string;
  onChange: (next: string) => void;
  onSubmit: (password: string) => void;
  disabled?: boolean;
  scramble?: boolean;
  shuffleSeed?: number;
  submitLabel?: string;
  shake?: number;
}

function shuffleDigits(): string[] {
  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
  for (let index = digits.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    const current = digits[index];
    const other = digits[swap];
    if (current === undefined || other === undefined) continue;
    digits[index] = other;
    digits[swap] = current;
  }
  return digits;
}

export function Keypad({
  value,
  onChange,
  onSubmit,
  disabled = false,
  scramble = false,
  shuffleSeed = 0,
  shake = 0,
}: KeypadProps) {
  const { t } = useTranslation();
  const order = useMemo(() => {
    const digits = scramble ? shuffleDigits() : ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
    return shuffleSeed < 0 ? [] : digits;
  }, [scramble, shuffleSeed]);

  function append(digit: string) {
    if (disabled || value.length >= PASSWORD_MAX_LENGTH) return;
    if (navigator.vibrate) navigator.vibrate(8);
    const next = `${value}${digit}`.slice(0, PASSWORD_MAX_LENGTH);
    onChange(next);
    if (next.length === PASSWORD_MAX_LENGTH) onSubmit(next);
  }

  function backspace() {
    if (disabled || value.length === 0) return;
    onChange(value.slice(0, -1));
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (disabled || event.metaKey || event.ctrlKey || event.altKey) return;
      if (/^\d$/.test(event.key)) {
        event.preventDefault();
        append(event.key);
      } else if (event.key === 'Backspace') {
        event.preventDefault();
        backspace();
      } else if (event.key === 'Enter' && value.length === PASSWORD_MAX_LENGTH) {
        event.preventDefault();
        onSubmit(value);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const shown = PASSWORD_MAX_LENGTH;

  return (
    <form
      className={cn('mx-auto w-full max-w-sm', shake > 0 && 'otp-shake')}
      key={shake}
      autoComplete="off"
      onSubmit={(event) => event.preventDefault()}
    >
      <div
        className="mb-6 flex min-h-8 flex-wrap items-center justify-center gap-2.5"
        role="status"
        aria-live="polite"
        aria-label={t('auth.digits', { count: value.length })}
      >
        {Array.from({ length: shown }, (_, index) => (
          <span
            key={index}
            className={cn(
              'h-3.5 w-3.5 rounded-full border transition-all duration-200',
              index < value.length
                ? 'bg-purple-500 border-purple-400 shadow-[0_0_12px_#a855f7]'
                : 'bg-[#080d19] border-slate-700',
            )}
          />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-3">
        {(scramble ? order : ['1', '2', '3', '4', '5', '6', '7', '8', '9']).map((digit) => (
          <button
            key={`${shuffleSeed}-${digit}`}
            type="button"
            disabled={disabled}
            aria-label={t('auth.key', { digit })}
            className="h-16 cursor-pointer rounded-2xl bg-[#0e1628] border border-slate-800 text-2xl font-bold text-white shadow-md hover:border-purple-500/60 hover:bg-[#16223d] active:scale-[0.96] transition-all touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 disabled:cursor-default disabled:opacity-40"
            onClick={() => append(digit)}
          >
            {digit}
          </button>
        ))}
        {scramble ? null : <span aria-hidden="true" />}
        {scramble ? null : (
          <button
            type="button"
            disabled={disabled}
            aria-label={t('auth.key', { digit: '0' })}
            className="h-16 cursor-pointer rounded-2xl bg-[#0e1628] border border-slate-800 text-2xl font-bold text-white shadow-md hover:border-purple-500/60 hover:bg-[#16223d] active:scale-[0.96] transition-all touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 disabled:cursor-default disabled:opacity-40"
            onClick={() => append('0')}
          >
            0
          </button>
        )}
        <button
          type="button"
          disabled={disabled}
          aria-label={t('auth.backspace')}
          className="grid h-16 cursor-pointer place-items-center rounded-2xl bg-[#141d33] border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 active:scale-[0.96] transition-all touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 disabled:cursor-default disabled:opacity-40"
          onClick={backspace}
          onPointerDown={() => {
            const timer = window.setTimeout(() => onChange(''), 550);
            const clear = () => window.clearTimeout(timer);
            window.addEventListener('pointerup', clear, { once: true });
            window.addEventListener('pointercancel', clear, { once: true });
          }}
        >
          <Delete className="h-6 w-6" />
        </button>
      </div>
    </form>
  );
}
