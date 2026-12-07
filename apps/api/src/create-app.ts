import { randomBytes, timingSafeEqual } from 'node:crypto';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance } from 'fastify';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from './common/http/cookies';
import { isAllowedFrontendOrigin } from './common/http/origins';
import type { AppContext } from './context';
import { registerRoutes } from './routes/register';
import { ErrorCode } from './shared';
import { isSessionUsable } from './modules/auth/domain/session.policy';
import { DomainError } from './shared-kernel/domain-error';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function createApp(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    logger: true,
    trustProxy: ctx.env.config.trustProxy,
    bodyLimit: 2_000_000,
  });
  app.decorate('ctx', ctx);

  await app.register(helmet, {
    contentSecurityPolicy: false,
    hsts: ctx.env.config.isProduction ? { maxAge: 15_552_000, includeSubDomains: true } : false,
    crossOriginResourcePolicy: {
      policy: ctx.env.config.cookieSecure ? 'cross-origin' : 'same-site',
    },
    referrerPolicy: { policy: 'no-referrer' },
  });
  await app.register(cors, {
    origin: (origin, callback) => {
      if (isAllowedFrontendOrigin(origin, ctx.env.config.frontendOrigin)) {
        callback(null, origin ?? true);
        return;
      }
      callback(new Error('Origin not allowed'), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
    exposedHeaders: ['X-CSRF-Token'],
  });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 5_000_000, files: 1 } });
  await app.register(rateLimit, { global: true, max: 120, timeWindow: 60_000 });
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Money Tracker API',
        description:
          'Private API. The browser sends the mt_session cookie and the X-CSRF-Token header.',
        version: '0.1.0',
      },
    },
  });

  app.addHook('onRequest', async (request, reply) => {
    request.currentUser = null;
    reply.header('Cache-Control', 'no-store');
    reply.header('Pragma', 'no-cache');
    const current = request.cookies[CSRF_COOKIE];
    const issued = !current || current.length < 32 ? randomBytes(32).toString('hex') : current;
    if (!current || current.length < 32) {
      reply.setCookie(CSRF_COOKIE, issued, {
        httpOnly: false,
        secure: ctx.env.config.cookieSecure,
        sameSite: ctx.env.config.cookieSecure ? 'none' : 'strict',
        path: '/',
        maxAge: 12 * 60 * 60,
      });
    }
    reply.header('X-CSRF-Token', issued);
  });

  app.addHook('preHandler', async (request) => {
    // This server-to-server route authenticates with a secret header, not browser cookies.
    if (
      SAFE_METHODS.has(request.method) ||
      request.routeOptions.url === '/api/bot/sync' ||
      request.routeOptions.url === '/api/investments/sync'
    )
      return;
    const header = request.headers[CSRF_HEADER];
    const presented = Array.isArray(header) ? header[0] : header;
    if (!tokensMatch(presented, request.cookies[CSRF_COOKIE])) {
      throw new DomainError(ErrorCode.CSRF_INVALID, 'Invalid CSRF token', 403);
    }
  });

  // Entry Mode Route Gate: operational routes return 409 while Entry Mode is active (fail closed)
  app.addHook('preHandler', async (request) => {
    if (!request.routeOptions.url) return;

    const url = request.routeOptions.url;
    const isAllowed =
      url.startsWith('/api/entry-mode') ||
      url.startsWith('/api/catalog') ||
      url.startsWith('/api/contacts') ||
      url.startsWith('/api/settings') ||
      url.startsWith('/api/auth') ||
      url.startsWith('/api/health') ||
      url.startsWith('/api/system') ||
      url.startsWith('/api/backup');

    if (isAllowed) return;

    // Operational routes: check if entry mode is active (fail closed)
    if (!ctx.entryMode?.isEntryModeActiveCached) return;
    const isActive = await ctx.entryMode.isEntryModeActiveCached();
    if (isActive) {
      throw new DomainError(
        ErrorCode.ENTRY_MODE_ACTIVE,
        'Entry Mode is active. Complete setup and Go Live before accessing operational routes.',
        409,
      );
    }
  });

  app.addHook('preHandler', async (request) => {
    if (request.routeOptions.config?.public || !request.routeOptions.url) return;
    const token = request.cookies[SESSION_COOKIE];
    if (!token) throw new DomainError(ErrorCode.AUTH_UNAUTHORIZED, 'Unauthorized', 401);
    const payload = await ctx.tokens.verify(token);
    const session = payload ? await ctx.auth.findSession(payload.sessionId) : null;
    if (
      !payload ||
      !session ||
      session.userId.toLowerCase() !== payload.userId.toLowerCase() ||
      !isSessionUsable(session, ctx.clock.now())
    ) {
      throw new DomainError(ErrorCode.AUTH_UNAUTHORIZED, 'Unauthorized', 401);
    }
    request.currentUser = {
      userId: session.userId,
      sessionId: session.id,
      expiresAt: session.expiresAt,
    };
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.status(404).send({ code: ErrorCode.NOT_FOUND, message: 'Not found' });
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof DomainError) {
      setRetryAfter(reply, error.details);
      return reply
        .status(error.statusCode)
        .send(errorBody(error.errorCode, error.message, error.details));
    }
    const statusCode = statusOf(error);
    if (statusCode === 429) {
      return reply.status(429).send(errorBody(ErrorCode.RATE_LIMITED, 'Too many requests'));
    }
    if (statusCode === 413) {
      return reply.status(413).send(errorBody(ErrorCode.VALIDATION_ERROR, 'Validation failed'));
    }
    request.log.error({ err: error }, 'Unhandled error');
    return reply.status(500).send(errorBody(ErrorCode.INTERNAL, 'Internal error'));
  });

  await app.register(registerRoutes, { prefix: '/api' });
  if (process.env.VERCEL !== '1') {
    await app.register(swaggerUi, { routePrefix: '/api/docs' });
  }

  return app;
}

function statusOf(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return 500;
  return typeof error.statusCode === 'number' ? error.statusCode : 500;
}

function tokensMatch(header: string | undefined, cookieValue: string | undefined): boolean {
  if (!header || !cookieValue) return false;
  const left = Buffer.from(header);
  const right = Buffer.from(cookieValue);
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function errorBody(code: string, message: string, details?: unknown) {
  if (details === undefined) return { code, message };
  return { code, message, details };
}

function setRetryAfter(
  reply: { header: (name: string, value: string) => void },
  details: unknown,
): void {
  if (typeof details !== 'object' || details === null || !('retryAfterMs' in details)) return;
  const retryAfterMs = details.retryAfterMs;
  if (typeof retryAfterMs !== 'number' || !Number.isFinite(retryAfterMs)) return;
  reply.header('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
}
