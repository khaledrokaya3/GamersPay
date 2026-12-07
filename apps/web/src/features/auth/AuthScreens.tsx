import type { SessionDto } from '../../contract';
import { PASSWORD_MIN_LENGTH } from '../../contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiClientError, api } from '../../shared/api/client';
import { formatDuration } from '../../shared/lib/format';
import { useUiStore } from '../../shared/state/ui-store';
import { startToast } from '../../shared/ui/notify';
import { Mark } from '../../shared/ui/states';
import { BiometricUnlock } from './biometric';
import { Keypad } from './Keypad';
import { PreferenceToggles } from './PreferenceToggles';

function retryAfter(error: unknown): number | null {
  if (!(error instanceof ApiClientError) || !error.details || typeof error.details !== 'object')
    return null;
  if (!('retryAfterMs' in error.details)) return null;
  return typeof error.details.retryAfterMs === 'number' ? error.details.retryAfterMs : null;
}

function messageFor(
  error: unknown,
  t: (key: string, options?: Record<string, string>) => string,
): string {
  if (!(error instanceof ApiClientError)) return t('errors.generic');
  const wait = retryAfter(error);
  if (error.code === 'AUTH_LOCKED' && wait !== null)
    return t('auth.locked', { time: formatDuration(wait) });
  const key = `errors.${error.code}`;
  const translated = t(key);
  return translated === key ? t('errors.generic') : translated;
}

export function SetupScreen() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<'create' | 'confirm'>('create');
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [seed, setSeed] = useState(0);

  const setup = useMutation({
    mutationFn: (password: string) =>
      api<SessionDto>('/auth/setup', { method: 'POST', body: { password }, auth: false }),
    onMutate: () => startToast(t('toast.signingIn')),
    onSuccess: async (session, _password, note) => {
      note.succeed(t('toast.signedIn'));
      queryClient.setQueryData(['auth-status'], { needsSetup: false, biometric: false });
      queryClient.setQueryData(['session'], session);
    },
    onError: (error, _password, note) => {
      note?.fail(error);
      setSeed((value) => value + 1);
    },
  });

  const value = step === 'create' ? first : second;
  const error = localError ?? (setup.error ? messageFor(setup.error, t) : null);

  return (
    <AuthFrame
      title={step === 'create' ? t('auth.setupTitle') : t('auth.confirmTitle')}
      hint={step === 'create' ? t('auth.setupHint') : t('auth.confirmHint')}
      error={error}
    >
      <Keypad
        value={value}
        shuffleSeed={seed}
        disabled={setup.isPending}
        submitLabel={t('auth.submit')}
        onChange={(next) => {
          setLocalError(null);
          if (step === 'create') setFirst(next);
          else setSecond(next);
        }}
        shake={seed}
        onSubmit={(password) => {
          if (password.length !== PASSWORD_MIN_LENGTH) return;
          if (step === 'create') {
            setFirst(password);
            setStep('confirm');
            setSecond('');
            return;
          }
          if (password !== first) {
            setLocalError(t('auth.mismatch'));
            setSecond('');
            setSeed((current) => current + 1);
            return;
          }
          setup.mutate(password);
        }}
      />
    </AuthFrame>
  );
}

export function LoginScreen() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const lockReason = useUiStore((state) => state.lockReason);
  const setLockReason = useUiStore((state) => state.setLockReason);
  const [value, setValue] = useState('');
  const [seed, setSeed] = useState(0);

  const status = useQuery({
    queryKey: ['auth-status'],
    queryFn: () =>
      api<{ needsSetup: boolean; biometric: boolean }>('/auth/status', { auth: false }),
  });

  const login = useMutation({
    mutationFn: (password: string) =>
      api<SessionDto>('/auth/login', { method: 'POST', body: { password }, auth: false }),
    onMutate: () => startToast(t('toast.signingIn')),
    onSuccess: async (session, _password, note) => {
      note.succeed(t('toast.signedIn'));
      setLockReason(null);
      queryClient.setQueryData(['session'], session);
    },
    onError: (error, _password, note) => {
      note?.fail(error);
      setValue('');
      setSeed((current) => current + 1);
    },
  });

  const reason =
    lockReason === 'expired'
      ? t('session.expired')
      : lockReason === 'manual'
        ? t('session.manualLock')
        : null;

  return (
    <AuthFrame
      title={t('auth.loginTitle')}
      hint={reason ?? t('auth.loginHint')}
      error={login.error ? messageFor(login.error, t) : null}
    >
      <BiometricUnlock
        enabled={status.data?.biometric === true}
        onUnlocked={(session) => {
          setLockReason(null);
          queryClient.setQueryData(['session'], session);
        }}
      />
      <Keypad
        value={value}
        shuffleSeed={seed}
        disabled={login.isPending}
        shake={seed}
        onChange={setValue}
        onSubmit={(password) => login.mutate(password)}
      />
    </AuthFrame>
  );
}

function AuthFrame({
  title,
  hint,
  error,
  children,
}: {
  title: string;
  hint: string;
  error: string | null;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="min-h-dvh bg-[radial-gradient(ellipse_at_top,_rgba(121,40,202,0.22),_transparent_60%),#060814] px-4 py-8">
      <div className="mx-auto flex min-h-[calc(100dvh-4rem)] w-full max-w-md flex-col">
        <PreferenceToggles />
        <div className="flex flex-1 flex-col justify-center py-6">
          <div className="mb-8 rounded-3xl border border-indigo-950/80 bg-[#0c1222]/90 p-8 shadow-[0_0_40px_rgba(0,0,0,0.8)] backdrop-blur-xl">
            <div className="mb-6 text-center">
              <Mark className="mx-auto h-24 w-auto rounded-3xl object-contain drop-shadow-[0_0_20px_rgba(139,92,246,0.35)]" />
              <h1 className="mt-3 text-2xl font-extrabold bg-gradient-to-r from-purple-400 via-indigo-300 to-cyan-300 bg-clip-text text-transparent">
                {title}
              </h1>
              <p className="mt-2 text-sm text-slate-400">{hint}</p>
              <p className="mt-1 text-xs text-slate-500">{t('auth.recommend')}</p>
            </div>
            {error ? (
              <p
                className="mb-4 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-center text-sm text-rose-400 shadow-[0_0_15px_rgba(244,63,94,0.15)]"
                role="alert"
              >
                {error}
              </p>
            ) : null}
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
