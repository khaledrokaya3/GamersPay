import { SESSION_TTL_MS } from '../../shared';
import type { FastifyReply } from 'fastify';

export const SESSION_COOKIE = 'mt_session';
export const CSRF_COOKIE = 'csrf_token';
export const CSRF_HEADER = 'x-csrf-token';

export function sessionCookieBase(secure: boolean) {
  return {
    httpOnly: true,
    secure,
    sameSite: (secure ? 'none' : 'strict') as 'none' | 'strict',
    path: '/',
  };
}

export function setSessionCookie(reply: FastifyReply, token: string, secure: boolean): void {
  reply.setCookie(SESSION_COOKIE, token, {
    ...sessionCookieBase(secure),
    maxAge: SESSION_TTL_MS / 1000,
  });
}

export function clearSessionCookie(reply: FastifyReply, secure: boolean): void {
  reply.clearCookie(SESSION_COOKIE, sessionCookieBase(secure));
}
