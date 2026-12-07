import type { PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser';
import type { SessionDto } from '../../contract';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Fingerprint } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiClientError, api, queryClient } from '../../shared/api/client';
import { Button } from '../../shared/ui/button';
import { ConfirmButton } from '../../shared/ui/confirm';
import { formatDateTime } from '../../shared/lib/format';
import { startToast } from '../../shared/ui/notify';

interface FingerprintDevice {
  id: string;
  deviceKind: string;
  ipAddress: string | null;
  location: string | null;
  lastUsedAt: string | null;
}

function usePlatformBiometric(): boolean | null {
  const [ready, setReady] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    const available =
      typeof PublicKeyCredential !== 'undefined' &&
      typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function';
    const pending = available
      ? PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
      : Promise.resolve(false);
    void pending.then((ok) => {
      if (active) setReady(ok);
    });
    return () => {
      active = false;
    };
  }, []);
  return ready;
}

export function BiometricUnlock({
  enabled,
  onUnlocked,
}: {
  enabled: boolean;
  onUnlocked: (session: SessionDto) => void;
}) {
  const { t } = useTranslation();
  const supported = usePlatformBiometric();
  const [message, setMessage] = useState<string | null>(null);
  const unlock = useMutation({
    mutationFn: async () => {
      const options = await api<Parameters<typeof startAuthentication>[0]['optionsJSON']>(
        '/auth/webauthn/login/options',
        { method: 'POST', body: {}, auth: false },
      );
      const assertion = await startAuthentication({ optionsJSON: options });
      const session = await api<SessionDto>('/auth/webauthn/login/verify', {
        method: 'POST',
        body: assertion,
        auth: false,
      });
      return { session, credentialId: assertion.id };
    },
    onMutate: () => startToast(t('toast.biometricWorking')),
    onSuccess: ({ session, credentialId }, _vars, note) => {
      localStorage.setItem('mt.webauthnId', credentialId);
      note.succeed(t('toast.signedIn'));
      setMessage(null);
      onUnlocked(session);
    },
    onError: (error, _vars, note) => {
      if (cancelled(error)) {
        note?.info(t('auth.biometricCancelled'));
        setMessage(t('auth.biometricCancelled'));
        return;
      }
      if (error instanceof ApiClientError && error.code === 'AUTH_INVALID_CREDENTIALS') {
        localStorage.removeItem('mt.webauthnId');
      }
      note?.fail(error);
      setMessage(
        error instanceof ApiClientError
          ? t(`errors.${error.code}`, { defaultValue: t('auth.biometricFailed') })
          : t('auth.biometricFailed'),
      );
    },
  });

  const startUnlock = useRef(unlock.mutate);
  useEffect(() => {
    startUnlock.current = unlock.mutate;
  });
  useEffect(() => {
    if (!enabled || supported !== true || !localStorage.getItem('mt.webauthnId')) return;
    const timer = window.setTimeout(() => startUnlock.current(), 0);
    return () => window.clearTimeout(timer);
  }, [enabled, supported]);

  if (!enabled || supported !== true) return null;
  return (
    <div className="mb-4 grid gap-2">
      <Button
        type="button"
        className="w-full"
        variant="secondary"
        disabled={unlock.isPending}
        onClick={() => unlock.mutate()}
      >
        <Fingerprint className="h-4 w-4" aria-hidden="true" />
        {t('auth.biometric')}
      </Button>
      {message ? <p className="text-center text-sm text-destructive">{message}</p> : null}
    </div>
  );
}

export function BiometricSettings() {
  const { t, i18n } = useTranslation();
  const supported = usePlatformBiometric();
  const status = useQuery({
    queryKey: ['auth-status'],
    queryFn: () => api<{ needsSetup: boolean; biometric: boolean }>('/auth/status'),
  });
  const devices = useQuery({
    queryKey: ['webauthn-devices'],
    queryFn: () => api<FingerprintDevice[]>('/auth/webauthn'),
  });
  const [message, setMessage] = useState<string | null>(null);
  const enabled = (devices.data?.length ?? 0) > 0 || status.data?.biometric === true;

  const enable = useMutation({
    mutationFn: async () => {
      const options = await api<PublicKeyCredentialCreationOptionsJSON>(
        '/auth/webauthn/register/options',
        { method: 'POST', body: {} },
      );
      const credential = await startRegistration({ optionsJSON: options });
      await api('/auth/webauthn/register/verify', { method: 'POST', body: credential });
      localStorage.setItem('mt.webauthnId', credential.id);
    },
    onMutate: () => startToast(t('toast.biometricWorking')),
    onSuccess: async (_data, _vars, note) => {
      note.succeed(t('toast.biometricOn'));
      setMessage(null);
      await queryClient.invalidateQueries({ queryKey: ['auth-status'] });
      await queryClient.invalidateQueries({ queryKey: ['webauthn-devices'] });
    },
    onError: (error, _vars, note) => {
      if (cancelled(error)) {
        note?.info(t('auth.biometricCancelled'));
        return;
      }
      note?.fail(error);
      setMessage(t('auth.biometricFailed'));
    },
  });

  const removeDevice = useMutation({
    mutationFn: (id: string) => api(`/auth/webauthn/${id}`, { method: 'DELETE' }),
    onMutate: () => startToast(t('toast.removing')),
    onSuccess: async (_data, _vars, note) => {
      note.succeed(t('toast.removed'));
      await queryClient.invalidateQueries({ queryKey: ['auth-status'] });
      await queryClient.invalidateQueries({ queryKey: ['webauthn-devices'] });
    },
    onError: (error, _vars, note) => note?.fail(error),
  });

  return (
    <div>
      <p className="font-medium">{t('settings.biometric')}</p>
      <p className="mt-1 text-sm text-muted-foreground">{t('settings.biometricHint')}</p>
      {enabled ? <p className="mt-2 text-sm">{t('settings.biometricOn')}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {supported === null ? null : supported ? (
          <Button
            type="button"
            variant={enabled ? 'secondary' : 'primary'}
            disabled={enable.isPending}
            onClick={() => enable.mutate()}
          >
            <Fingerprint className="h-4 w-4" aria-hidden="true" />
            {enabled ? t('settings.biometricAdd') : t('settings.biometricEnable')}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">{t('settings.biometricUnsupported')}</p>
        )}
      </div>
      {devices.data && devices.data.length > 0 ? (
        <ul className="mt-3 grid gap-2">
          {devices.data.map((device) => (
            <li key={device.id} className="rounded-xl bg-background p-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium">
                  {t(`settings.device.${device.deviceKind}`, { defaultValue: device.deviceKind })}
                </p>
                <ConfirmButton
                  label={t('common.remove')}
                  title={t('confirm.title')}
                  body={t('confirm.body')}
                  disabled={removeDevice.isPending}
                  onConfirm={() => removeDevice.mutateAsync(device.id)}
                />
              </div>
              <p className="mt-2 text-muted-foreground">
                {t('settings.biometricLast')}:{' '}
                {device.lastUsedAt
                  ? formatDateTime(device.lastUsedAt, i18n.language, 'Africa/Cairo')
                  : '—'}
              </p>
              <p className="text-muted-foreground">
                {t('settings.biometricPlace')}: {placeLabel(device.location, t)}
              </p>
              <p className="text-muted-foreground">
                {t('settings.biometricIp')}: {device.ipAddress || '—'}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {message ? <p className="mt-2 text-sm text-destructive">{message}</p> : null}
    </div>
  );
}

function placeLabel(
  location: string | null,
  t: (key: string, options?: Record<string, string>) => string,
): string {
  if (!location) return '—';
  if (location === 'local') return t('settings.biometricLocal');
  return location;
}

function cancelled(error: unknown): boolean {
  return error instanceof Error && error.name === 'NotAllowedError';
}
