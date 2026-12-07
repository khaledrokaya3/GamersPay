import { AlertTriangle, Check, Info, Loader2, X, type LucideIcon } from 'lucide-react';
import { createElement } from 'react';
import toast from 'react-hot-toast';
import { i18n } from '../../app/i18n';
import { ApiClientError } from '../api/client';
import { formatDuration } from '../lib/format';

function mark(Icon: LucideIcon, className: string) {
  return createElement(Icon, { className, strokeWidth: 2.25, 'aria-hidden': true });
}

export const toastIcons = {
  success: mark(Check, 'h-5 w-5 text-primary'),
  error: mark(X, 'h-5 w-5 text-destructive'),
  warning: mark(AlertTriangle, 'h-5 w-5 text-accent'),
  info: mark(Info, 'h-5 w-5 text-primary'),
  loading: mark(Loader2, 'h-5 w-5 animate-spin text-primary'),
};

export type ToastNote = {
  succeed: (message: string) => void;
  fail: (error: unknown) => void;
  warn: (message: string) => void;
  info: (message: string) => void;
};

export function errorText(error: unknown): string {
  if (!(error instanceof ApiClientError)) return i18n.t('errors.generic');
  const details = error.details;
  if (
    error.code === 'AUTH_LOCKED' &&
    details &&
    typeof details === 'object' &&
    'retryAfterMs' in details &&
    typeof details.retryAfterMs === 'number'
  ) {
    return i18n.t('auth.locked', { time: formatDuration(details.retryAfterMs) });
  }
  const key = `errors.${error.code}`;
  const translated = i18n.t(key);
  return translated === key ? i18n.t('errors.generic') : translated;
}

export function startToast(loading: string): ToastNote {
  const id = toast.loading(loading, { icon: toastIcons.loading });
  return {
    succeed: (message) => toast.success(message, { id, icon: toastIcons.success }),
    fail: (error) => toast.error(errorText(error), { id, icon: toastIcons.error }),
    warn: (message) => toast(message, { id, icon: toastIcons.warning }),
    info: (message) => toast(message, { id, icon: toastIcons.info }),
  };
}

export function notifySuccess(message: string): void {
  toast.success(message, { icon: toastIcons.success });
}

export function notifyError(error: unknown): void {
  toast.error(errorText(error), { icon: toastIcons.error });
}

export function notifyWarning(message: string): void {
  toast(message, { icon: toastIcons.warning });
}

export function toastTask<T>(
  work: Promise<T>,
  messages: {
    loading: string;
    success: string | ((value: T) => string);
  },
): void {
  void toast
    .promise(
      work,
      {
        loading: messages.loading,
        success: messages.success,
        error: (error) => errorText(error),
      },
      {
        loading: { icon: toastIcons.loading },
        success: { icon: toastIcons.success },
        error: { icon: toastIcons.error },
      },
    )
    .catch(() => undefined);
}
