import { Upload } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';

export function FileField({
  label,
  accept,
  required = false,
  file,
  onChange,
  className,
}: {
  label: string;
  accept?: string;
  required?: boolean;
  file: File | null;
  onChange: (file: File | null) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const status = required ? t('common.required') : t('common.optional');

  useEffect(() => {
    if (!file && inputRef.current) inputRef.current.value = '';
  }, [file]);

  return (
    <div className={className}>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-sm font-medium" id={`${id}-label`}>
          {label}
        </span>
        <span
          id={`${id}-status`}
          className={cn(
            'rounded-full px-2 py-0.5 text-xs font-semibold',
            required ? 'bg-primary/15 text-primary' : 'bg-secondary text-muted-foreground',
          )}
        >
          {status}
        </span>
      </div>
      <label
        htmlFor={id}
        className="flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-2 focus-within:border-ring focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--ring)_22%,transparent)]"
      >
        <span className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg bg-secondary px-3 text-sm font-semibold">
          <Upload className="h-4 w-4" aria-hidden="true" />
          {t('common.chooseFile')}
        </span>
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-sm',
            file ? 'text-foreground' : 'text-muted-foreground',
          )}
        >
          {file?.name ?? t('common.noFile')}
        </span>
        <input
          ref={inputRef}
          id={id}
          className="sr-only"
          type="file"
          accept={accept}
          required={required}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-status`}
          onChange={(event) => onChange(event.target.files?.[0] ?? null)}
        />
      </label>
    </div>
  );
}
