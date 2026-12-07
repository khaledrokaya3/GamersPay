import type { UpdateSettingsInput } from '../../contract';
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, KeyRound, Lock, Search, Settings, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BiometricSettings } from '../auth/biometric';
import { PreferenceToggles } from '../auth/PreferenceToggles';
import { Keypad } from '../auth/Keypad';
import {
  ApiClientError,
  api,
  apiUrl,
  currentCsrfToken,
  dropPrivateCache,
  queryClient,
} from '../../shared/api/client';
import { formatDateTime } from '../../shared/lib/format';
import { useUiStore } from '../../shared/state/ui-store';
import { Button } from '../../shared/ui/button';
import { notifySuccess, startToast } from '../../shared/ui/notify';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';

interface AuditPage {
  items: {
    id: string;
    action: string;
    createdAt: string;
    ipAddress: string | null;
  }[];
  nextCursor: string | null;
}

export function SettingsPage() {
  const { t, i18n } = useTranslation();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const desktopView = useUiStore((state) => state.desktopView);
  const setDesktopView = useUiStore((state) => state.setDesktopView);

  const update = useMutation({
    mutationFn: (patch: UpdateSettingsInput) => api('/settings', { method: 'PATCH', body: patch }),
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data);
    },
  });

  return (
    <section className="mx-auto max-w-6xl">
      <PageHeader title={t('settings.title')} icon={Settings} />
      <div className="grid gap-4">
        <Card title={t('settings.appearance')}>
          <p className="mb-2 text-sm font-medium">{t('settings.language')}</p>
          <PreferenceToggles onPersist={(patch) => update.mutate(patch)} />
          <div className="mt-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold">{t('settings.desktopView')}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t('settings.desktopViewHint')}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={desktopView}
              onClick={() => setDesktopView(!desktopView)}
              className={`relative h-7 w-12 shrink-0 rounded-full border transition-colors ${
                desktopView ? 'border-purple-400 bg-purple-600' : 'border-slate-700 bg-slate-800'
              }`}
            >
              <span
                className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-transform ${
                  desktopView ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
              <span className="sr-only">
                {desktopView ? t('settings.desktopViewOn') : t('settings.desktopViewOff')}
              </span>
            </button>
          </div>
        </Card>

        <Card title={t('settings.security')}>
          <BiometricSettings />
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setPasswordOpen(true)}>
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              {t('settings.changePassword')}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                notifySuccess(t('toast.locked'));
                useUiStore.getState().setLockReason('manual');
                void api('/auth/lock', { method: 'POST', auth: false }).finally(() => {
                  dropPrivateCache('manual');
                });
              }}
            >
              <Lock className="h-4 w-4" aria-hidden="true" />
              {t('session.lock')}
            </Button>
          </div>
        </Card>

        <Card title={t('settings.backup')}>
          <BackupCard />
        </Card>

        <Card title={t('settings.audit')}>
          <AuditList locale={i18n.language} />
        </Card>

        <Card title={t('settings.dangerZone')} danger>
          <p className="mb-3 text-sm text-muted-foreground">{t('settings.dangerZoneHint')}</p>
          <Button variant="danger" onClick={() => setResetOpen(true)}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            {t('settings.resetDatabase')}
          </Button>
        </Card>
      </div>
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
      <ResetDatabaseDialog open={resetOpen} onOpenChange={setResetOpen} />
    </section>
  );
}

function Card({
  title,
  children,
  danger,
}: {
  title: string;
  children: React.ReactNode;
  danger?: boolean;
}) {
  return (
    <section
      className={`rounded-2xl border bg-[#0c1222]/90 p-5 shadow-lg backdrop-blur-sm ${
        danger ? 'border-red-900/70' : 'border-slate-800/80'
      }`}
    >
      <h2
        className={`mb-4 text-base font-bold bg-gradient-to-r bg-clip-text text-transparent ${
          danger ? 'from-red-300 to-red-500' : 'from-white to-slate-200'
        }`}
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

function AuditList({ locale }: { locale: string }) {
  const { t } = useTranslation();
  const [action, setAction] = useState('');
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const [page, setPage] = useState(0);
  const cursor = cursors[page];
  const audit = useQuery({
    queryKey: ['audit', cursor ?? '', action],
    queryFn: () =>
      api<AuditPage>(
        `/audit?limit=12${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}${action ? `&action=${encodeURIComponent(action)}` : ''}`,
      ),
  });

  if (audit.isLoading) return <ListSkeleton rows={2} />;
  if (audit.isError) return <p className="text-sm text-destructive">{t('common.error')}</p>;
  const items = audit.data?.items ?? [];

  return (
    <div>
      <div className="icon-field relative mb-3">
        <Search
          className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          className="field"
          value={action}
          placeholder={t('common.search')}
          aria-label={t('common.search')}
          onChange={(event) => {
            setAction(event.target.value);
            setCursors([undefined]);
            setPage(0);
          }}
        />
      </div>
      {items.length === 0 ? (
        <EmptyState title={t('settings.auditEmpty')} body={t('settings.audit')} />
      ) : (
        <ul className="divide-y divide-border">
          {items.map((item) => (
            <li key={item.id} className="py-3">
              <p className="font-medium">
                {t(`audit.${item.action}`, { defaultValue: item.action })}
              </p>
              <p className="text-sm text-muted-foreground">
                {formatDateTime(item.createdAt, locale, 'Africa/Cairo')}
                {item.ipAddress ? ` · ${item.ipAddress}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-sm text-muted-foreground">
          {t('common.pageStatus', {
            page: page + 1,
            pages: audit.data?.nextCursor ? '…' : page + 1,
            total: items.length,
          })}
        </span>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            disabled={page === 0}
            onClick={() => setPage((current) => Math.max(0, current - 1))}
          >
            {t('common.prev')}
          </Button>
          <Button
            variant="secondary"
            disabled={!audit.data?.nextCursor}
            onClick={() => {
              const next = audit.data?.nextCursor;
              if (!next) return;
              setCursors((current) => {
                const copy = current.slice(0, page + 1);
                copy[page + 1] = next;
                return copy;
              });
              setPage((current) => current + 1);
            }}
          >
            {t('common.next')}
          </Button>
        </div>
      </div>
    </div>
  );
}

function BackupCard() {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [zipPassword, setZipPassword] = useState('');
  const [includeAttachments, setIncludeAttachments] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const download = useMutation({
    mutationFn: async () => {
      const csrf = currentCsrfToken();
      const response = await fetch(apiUrl('/backup'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        },
        body: JSON.stringify({ password, zipPassword, includeAttachments }),
      });
      if (!response.ok) throw new Error('backup');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `finance-backup.zip`;
      link.click();
      URL.revokeObjectURL(url);
    },
    onMutate: () => startToast(t('toast.backupWorking')),
    onSuccess: (_data, _vars, note) => note.succeed(t('toast.backupReady')),
    onError: (error, _vars, note) => {
      note?.fail(error);
      setError(t('errors.generic'));
    },
  });
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        download.mutate();
      }}
    >
      <p className="text-sm text-muted-foreground">{t('settings.backupHint')}</p>
      <input
        className="h-11 rounded-xl border border-border bg-background px-3"
        inputMode="numeric"
        placeholder={t('ledger.backupPassword')}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      <input
        className="h-11 rounded-xl border border-border bg-background px-3"
        placeholder={t('ledger.zipPassword')}
        value={zipPassword}
        onChange={(event) => setZipPassword(event.target.value)}
      />
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={includeAttachments}
          onChange={(event) => setIncludeAttachments(event.target.checked)}
        />
        {t('ledger.includeFiles')}
      </label>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit">
        <Download className="h-4 w-4" aria-hidden="true" />
        {t('settings.backupAction')}
      </Button>
    </form>
  );
}

function ChangePasswordDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState(0);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const values = [current, next, confirm];
  const labels = [
    t('settings.currentPassword'),
    t('settings.newPassword'),
    t('settings.confirmPassword'),
  ];

  const change = useMutation({
    mutationFn: () =>
      api('/auth/change-password', {
        method: 'POST',
        body: { currentPassword: current, newPassword: next },
      }),
    onMutate: () => startToast(t('toast.saving')),
    onSuccess: (_data, _vars, note) => {
      note.succeed(t('toast.passwordChanged'));
      dropPrivateCache('manual');
    },
    onError: (changeError: unknown, _vars, note) => {
      note?.fail(changeError);
      const code = changeError instanceof ApiClientError ? changeError.code : 'INTERNAL';
      const key = `errors.${code}`;
      const translated = t(key);
      setError(translated === key ? t('errors.generic') : translated);
      setStep(0);
      setCurrent('');
      setNext('');
      setConfirm('');
    },
  });

  function setValue(value: string) {
    if (step === 0) setCurrent(value);
    else if (step === 1) setNext(value);
    else setConfirm(value);
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen);
        setStep(0);
        setCurrent('');
        setNext('');
        setConfirm('');
        setError(null);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content className="modal-sheet fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-3xl bg-card p-4 focus:outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl">
          <Dialog.Title className="mb-1 text-lg font-semibold">
            {t('settings.changePassword')}
          </Dialog.Title>
          <p className="mb-4 text-sm text-muted-foreground">{labels[step]}</p>
          {error ? (
            <p className="mb-3 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <Keypad
            value={values[step] ?? ''}
            shuffleSeed={step}
            disabled={change.isPending}
            shake={error ? step + 1 : 0}
            onChange={setValue}
            onSubmit={(password) => {
              if (password.length !== 8) return;
              if (step === 0) {
                setCurrent(password);
                setStep(1);
                return;
              }
              if (step === 1) {
                setNext(password);
                setStep(2);
                return;
              }
              if (password !== next) {
                setError(t('auth.mismatch'));
                setConfirm('');
                return;
              }
              if (password === current) {
                setError(t('errors.AUTH_PASSWORD_UNCHANGED'));
                setConfirm('');
                return;
              }
              setConfirm(password);
              change.mutate();
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ResetDatabaseDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [current, setCurrent] = useState('');
  const [error, setError] = useState<string | null>(null);

  const reset = useMutation({
    mutationFn: () =>
      api('/settings/reset-database', { method: 'POST', body: { password: current } }),
    onSuccess: () => {
      dropPrivateCache('manual');
      window.location.assign('/');
    },
    onError: (resetError: unknown) => {
      const code = resetError instanceof ApiClientError ? resetError.code : 'INTERNAL';
      const key = `errors.${code}`;
      const translated = t(key);
      setError(translated === key ? t('errors.generic') : translated);
      setCurrent('');
    },
  });

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen);
        setCurrent('');
        setError(null);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content className="modal-sheet fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-3xl bg-card p-4 focus:outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl">
          <Dialog.Title className="mb-1 text-lg font-semibold text-red-300">
            {t('settings.resetDatabase')}
          </Dialog.Title>
          <p className="mb-2 text-sm font-medium">{t('settings.resetDatabaseConfirm')}</p>
          <p className="mb-4 text-sm text-destructive">{t('settings.resetDatabaseWarning')}</p>
          {error ? (
            <p className="mb-3 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (current) reset.mutate();
            }}
          >
            <input
              className="h-11 rounded-xl border border-border bg-background px-3"
              inputMode="numeric"
              type="password"
              autoComplete="current-password"
              placeholder={t('settings.currentPassword')}
              aria-label={t('settings.currentPassword')}
              value={current}
              onChange={(event) => setCurrent(event.target.value)}
            />
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => onOpenChange(false)}
                disabled={reset.isPending}
              >
                {t('common.cancel')}
              </Button>
              <Button type="submit" variant="danger" disabled={!current || reset.isPending}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {t('settings.resetDatabaseAction')}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
