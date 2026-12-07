import type { FastifyRequest } from 'fastify';
import { ErrorCode } from '../shared';
import { DomainError } from '../shared-kernel/domain-error';
import type { CurrentSession } from '../types/fastify';

export function routeId(params: unknown): string {
  if (
    typeof params === 'object' &&
    params !== null &&
    'id' in params &&
    typeof params.id === 'string'
  ) {
    return params.id;
  }
  throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
    { path: 'id', code: 'invalid' },
  ]);
}

export function requireUser(request: FastifyRequest): CurrentSession {
  if (!request.currentUser) {
    throw new DomainError(ErrorCode.AUTH_UNAUTHORIZED, 'Unauthorized', 401);
  }
  return request.currentUser;
}

export function routeSpec(options: {
  tag: string;
  summary: string;
  description?: string;
  isPublic?: boolean;
  limit?: { max: number; timeWindow: number } | false;
}) {
  return {
    schema: {
      tags: [options.tag],
      summary: options.summary,
      description: options.description,
    },
    config: {
      public: options.isPublic ?? false,
      ...(options.limit !== undefined ? { rateLimit: options.limit } : {}),
    },
  };
}
