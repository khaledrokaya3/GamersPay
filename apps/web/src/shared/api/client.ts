import type { ApiErrorBody } from '../../contract';
import { QueryClient } from '@tanstack/react-query';
import { useUiStore } from '../state/ui-store';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: true,
      staleTime: 5_000,
    },
  },
});

export function dropPrivateCache(reason: 'expired' | 'manual'): void {
  if (useUiStore.getState().lockReason === null) {
    useUiStore.getState().setLockReason(reason);
  }
  queryClient.setQueryData(['session'], null);
  queryClient.removeQueries({
    predicate: (query) => {
      const key = query.queryKey[0];
      return key !== 'auth-status' && key !== 'session';
    },
  });
}

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(code);
    this.name = 'ApiClientError';
  }
}

let csrfMemory: string | null = null;

function readCookie(name: string): string | null {
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function csrfToken(): string | null {
  return csrfMemory ?? readCookie('csrf_token');
}

export function currentCsrfToken(): string | null {
  return csrfToken();
}

function rememberCsrf(response: Response): void {
  const issued = response.headers.get('x-csrf-token');
  if (issued) csrfMemory = issued;
}

function isErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === 'object' && value !== null && 'code' in value && typeof value.code === 'string'
  );
}

export function apiUrl(path: string): string {
  const suffix = `/api${path.startsWith('/') ? path : `/${path}`}`;
  // The live site proxies /api on its own host. A separate API host is a different
  // site, and phones block the login cookie on that cross-site call.
  if (import.meta.env.PROD) return suffix;
  const raw = (import.meta.env.VITE_API_BASE ?? '').trim().replace(/\/+$/, '');
  if (!raw) return suffix;
  if (/^https?:\/\//i.test(raw)) return `${raw}${suffix}`;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(raw)) return `http://${raw}${suffix}`;
  return `https://${raw}${suffix}`;
}

export async function api<T>(
  path: string,
  options?: { method?: string; body?: unknown; auth?: boolean },
): Promise<T> {
  const csrf = csrfToken();
  const response = await fetch(apiUrl(path), {
    method: options?.method ?? (options?.body === undefined ? 'GET' : 'POST'),
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(options?.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    body:
      options?.body === undefined
        ? undefined
        : typeof options.body === 'string'
          ? options.body
          : JSON.stringify(options.body),
  });

  if (response.status === 204) {
    rememberCsrf(response);
    return undefined as T;
  }

  rememberCsrf(response);
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new ApiClientError(
      response.status,
      isErrorBody(payload) ? payload.code : 'INTERNAL',
      isErrorBody(payload) ? payload.details : undefined,
    );
    if (response.status === 401 && options?.auth !== false) dropPrivateCache('expired');
    throw error;
  }
  return payload as T;
}

export async function apiText(path: string, body: unknown): Promise<string> {
  const csrf = csrfToken();
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    credentials: 'include',
    headers: {
      Accept: 'text/plain',
      'Content-Type': 'application/json',
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    body: JSON.stringify(body),
  });
  rememberCsrf(response);
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    if (response.status === 401) dropPrivateCache('expired');
    throw new ApiClientError(response.status, isErrorBody(payload) ? payload.code : 'INTERNAL');
  }
  return response.text();
}

export async function apiUpload<T>(path: string, form: FormData): Promise<T> {
  const csrf = csrfToken();
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    credentials: 'include',
    headers: { ...(csrf ? { 'X-CSRF-Token': csrf } : {}) },
    body: form,
  });
  rememberCsrf(response);
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) dropPrivateCache('expired');
    throw new ApiClientError(response.status, isErrorBody(payload) ? payload.code : 'INTERNAL');
  }
  return payload as T;
}
