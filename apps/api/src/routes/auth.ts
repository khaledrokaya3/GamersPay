import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';
import { AuditAction, changePasswordSchema, loginSchema, setupSchema } from '../shared';
import { clientIp, clientUserAgent } from '../common/http/client-meta';
import { clearSessionCookie, setSessionCookie } from '../common/http/cookies';
import { webauthnParty } from '../common/http/origins';
import { parseBody } from '../http/parse';
import { requireUser, routeId, routeSpec } from '../http/route';
import type { IssuedSession } from '../modules/auth/application/auth.types';

const registrationSchema = z
  .object({
    id: z.string().min(1).max(1024),
    rawId: z.string().min(1).max(1024),
    type: z.literal('public-key'),
    response: z
      .object({
        clientDataJSON: z.string().min(1),
        attestationObject: z.string().min(1),
      })
      .passthrough(),
  })
  .passthrough();

const authenticationSchema = z
  .object({
    id: z.string().min(1).max(1024),
    rawId: z.string().min(1).max(1024),
    type: z.literal('public-key'),
    response: z
      .object({
        clientDataJSON: z.string().min(1),
        authenticatorData: z.string().min(1),
        signature: z.string().min(1),
      })
      .passthrough(),
  })
  .passthrough();

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/auth/status',
    routeSpec({
      tag: 'auth',
      summary: 'Whether the owner password still needs setup',
      isPublic: true,
    }),
    async () => {
      const status = await app.ctx.authStatus.execute();
      const biometric = status.needsSetup ? false : await app.ctx.webauthn.enabled();
      return { ...status, biometric };
    },
  );

  app.post(
    '/auth/setup',
    routeSpec({
      tag: 'auth',
      summary: 'Create the owner password and start a session',
      description: 'Body: { password: string }',
      isPublic: true,
      limit: { max: 5, timeWindow: 60_000 },
    }),
    async (request, reply) => {
      const body = parseBody(setupSchema, request.body);
      const issued = await app.ctx.setupOwner.execute(body.password, meta(request));
      await attachSession(app, reply, issued);
      return { expiresAt: issued.expiresAt, remainingMs: issued.remainingMs };
    },
  );

  app.post(
    '/auth/login',
    routeSpec({
      tag: 'auth',
      summary: 'Log in with the owner password',
      description: 'Body: { password: string }',
      isPublic: true,
      limit: { max: 10, timeWindow: 60_000 },
    }),
    async (request, reply) => {
      const body = parseBody(loginSchema, request.body);
      const issued = await app.ctx.login.execute(body.password, meta(request));
      await attachSession(app, reply, issued);
      return { expiresAt: issued.expiresAt, remainingMs: issued.remainingMs };
    },
  );

  app.get(
    '/auth/session',
    routeSpec({ tag: 'auth', summary: 'Current session lifetime' }),
    (request) => app.ctx.session.execute(requireUser(request).sessionId),
  );

  app.post(
    '/auth/logout',
    routeSpec({ tag: 'auth', summary: 'End the session' }),
    async (request, reply) => {
      const user = requireUser(request);
      await app.ctx.revoke.execute(user.sessionId, user.userId, AuditAction.Logout, meta(request));
      clearSessionCookie(reply, app.ctx.env.config.cookieSecure);
      return reply.code(204).send();
    },
  );

  app.post(
    '/auth/lock',
    routeSpec({ tag: 'auth', summary: 'Lock the session' }),
    async (request, reply) => {
      const user = requireUser(request);
      await app.ctx.revoke.execute(user.sessionId, user.userId, AuditAction.Lock, meta(request));
      clearSessionCookie(reply, app.ctx.env.config.cookieSecure);
      return reply.code(204).send();
    },
  );

  app.post(
    '/auth/change-password',
    routeSpec({
      tag: 'auth',
      summary: 'Change the owner password and end the session',
      description: 'Body: { currentPassword: string, newPassword: string }',
      limit: { max: 5, timeWindow: 60_000 },
    }),
    async (request, reply) => {
      const user = requireUser(request);
      const body = parseBody(changePasswordSchema, request.body);
      await app.ctx.changePassword.execute(
        user.userId,
        body.currentPassword,
        body.newPassword,
        meta(request),
      );
      clearSessionCookie(reply, app.ctx.env.config.cookieSecure);
      return reply.code(204).send();
    },
  );

  app.post(
    '/auth/webauthn/register/options',
    routeSpec({ tag: 'auth', summary: 'Start fingerprint registration' }),
    (request) => {
      requireUser(request);
      const party = webauthnParty(request.headers.origin, app.ctx.env.config.frontendOrigin);
      return app.ctx.webauthn.registrationOptions(party.rpId);
    },
  );

  app.post(
    '/auth/webauthn/register/verify',
    routeSpec({ tag: 'auth', summary: 'Finish fingerprint registration' }),
    async (request) => {
      const user = requireUser(request);
      const party = webauthnParty(request.headers.origin, app.ctx.env.config.frontendOrigin);
      const body = parseBody(registrationSchema, request.body);
      await app.ctx.webauthn.verifyRegistration(
        body as unknown as RegistrationResponseJSON,
        party.origin,
        party.rpId,
        meta(request),
      );
      return { userId: user.userId };
    },
  );

  app.post(
    '/auth/webauthn/login/options',
    routeSpec({
      tag: 'auth',
      summary: 'Start fingerprint unlock',
      isPublic: true,
      limit: { max: 10, timeWindow: 60_000 },
    }),
    (request) => {
      const party = webauthnParty(request.headers.origin, app.ctx.env.config.frontendOrigin);
      return app.ctx.webauthn.authenticationOptions(party.rpId, meta(request));
    },
  );

  app.post(
    '/auth/webauthn/login/verify',
    routeSpec({
      tag: 'auth',
      summary: 'Finish fingerprint unlock and start a session',
      isPublic: true,
      limit: { max: 10, timeWindow: 60_000 },
    }),
    async (request, reply) => {
      const party = webauthnParty(request.headers.origin, app.ctx.env.config.frontendOrigin);
      const body = parseBody(authenticationSchema, request.body);
      const issued = await app.ctx.webauthn.verifyAuthentication(
        body as unknown as AuthenticationResponseJSON,
        party.origin,
        party.rpId,
        meta(request),
      );
      await attachSession(app, reply, issued);
      return { expiresAt: issued.expiresAt, remainingMs: issued.remainingMs };
    },
  );

  app.get(
    '/auth/webauthn',
    routeSpec({ tag: 'auth', summary: 'List fingerprint devices' }),
    (request) => {
      requireUser(request);
      return app.ctx.webauthn.list();
    },
  );

  app.delete(
    '/auth/webauthn/:id',
    routeSpec({ tag: 'auth', summary: 'Remove one fingerprint device' }),
    async (request, reply) => {
      requireUser(request);
      await app.ctx.webauthn.removeOne(routeId(request.params), meta(request));
      return reply.code(204).send();
    },
  );

  app.delete(
    '/auth/webauthn',
    routeSpec({ tag: 'auth', summary: 'Turn off fingerprint unlock' }),
    async (request, reply) => {
      requireUser(request);
      await app.ctx.webauthn.remove(meta(request));
      return reply.code(204).send();
    },
  );
}

function meta(request: FastifyRequest) {
  return { ipAddress: clientIp(request), userAgent: clientUserAgent(request) };
}

async function attachSession(
  app: FastifyInstance,
  reply: FastifyReply,
  issued: IssuedSession,
): Promise<void> {
  const token = await app.ctx.tokens.sign({
    userId: issued.userId,
    sessionId: issued.sessionId,
    issuedAt: new Date(issued.issuedAt),
    expiresAt: new Date(issued.expiresAt),
  });
  setSessionCookie(reply, token, app.ctx.env.config.cookieSecure);
}
