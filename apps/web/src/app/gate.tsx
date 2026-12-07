import type { AuthStatusDto, SessionDto } from '../contract';
import type { EntryModeStatusDto } from '../contract/entry-mode';
import { useQuery } from '@tanstack/react-query';
import { Compass, Home } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useLocation, Navigate } from 'react-router-dom';
import { LoginScreen, SetupScreen } from '../features/auth/AuthScreens';
import { ApiClientError, api } from '../shared/api/client';
import { Button } from '../shared/ui/button';
import { FullScreenError, FullScreenLoader } from '../shared/ui/states';

export function Root() {
  const { t } = useTranslation();
  const status = useQuery({
    queryKey: ['auth-status'],
    queryFn: () => api<AuthStatusDto>('/auth/status', { auth: false }),
    retry: 2,
    retryDelay: 400,
  });

  if (status.isLoading) return <FullScreenLoader label={t('common.loading')} />;
  if (!status.data) {
    return (
      <FullScreenError
        title={t('common.error')}
        action={t('common.retry')}
        onRetry={() => void status.refetch()}
      />
    );
  }
  if (status.data.needsSetup) return <SetupScreen />;
  return <SessionGate />;
}

function SessionGate() {
  const { t } = useTranslation();
  const location = useLocation();
  const session = useQuery({
    queryKey: ['session'],
    queryFn: async () => {
      try {
        return await api<SessionDto>('/auth/session', { auth: false });
      } catch (error) {
        if (error instanceof ApiClientError && error.status === 401) return null;
        throw error;
      }
    },
    retry: 2,
    retryDelay: 400,
    refetchInterval: 15_000,
  });

  const entryModeStatus = useQuery({
    queryKey: ['entry-mode-status'],
    queryFn: () => api<EntryModeStatusDto>('/entry-mode/status'),
    enabled: Boolean(session.data),
    retry: 2,
    retryDelay: 400,
    refetchInterval: 15_000,
  });

  if (session.isLoading || (session.data && entryModeStatus.isLoading)) {
    return <FullScreenLoader label={t('common.loading')} />;
  }
  if (session.isError && session.data === undefined) {
    return (
      <FullScreenError
        title={t('common.error')}
        action={t('common.retry')}
        onRetry={() => void session.refetch()}
      />
    );
  }
  if (!session.data) return <LoginScreen />;

  const isEntryMode = Boolean(entryModeStatus.data?.entryModeActive);
  const path = location.pathname;
  const isAllowedInEntryMode =
    path.startsWith('/entry-mode') ||
    path.startsWith('/catalog') ||
    path.startsWith('/contacts') ||
    path.startsWith('/settings');

  if (isEntryMode && !isAllowedInEntryMode) {
    return <Navigate to="/entry-mode" replace />;
  }
  if (!isEntryMode && path.startsWith('/entry-mode')) {
    return <Navigate to="/" replace />;
  }

  return <Outlet />;
}

export function RouteErrorPage() {
  const { t } = useTranslation();
  return (
    <FullScreenError
      title={t('common.error')}
      action={t('common.retry')}
      onRetry={() => window.location.assign('/')}
    />
  );
}

export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <section className="rise mx-auto flex min-h-[60dvh] max-w-md flex-col items-center justify-center px-4 text-center">
      <span className="grid h-16 w-16 place-items-center rounded-3xl bg-secondary text-primary">
        <Compass className="h-8 w-8" aria-hidden="true" />
      </span>
      <p className="mt-4 text-5xl font-semibold tabular-nums">404</p>
      <h1 className="mt-2 text-xl font-semibold">{t('notFound.title')}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t('notFound.body')}</p>
      <Button className="mt-6" asChild>
        <Link to="/">
          <Home className="h-4 w-4" aria-hidden="true" />
          {t('notFound.home')}
        </Link>
      </Button>
    </section>
  );
}
