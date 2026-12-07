import type { FastifyRequest } from 'fastify';

export function clientIp(request: FastifyRequest): string {
  const ip = request.ip || 'unknown';
  return ip.replace(/[\r\n]/g, '').slice(0, 64) || 'unknown';
}

export function clientUserAgent(request: FastifyRequest): string | null {
  const header = request.headers['user-agent'];
  const userAgent = Array.isArray(header) ? header[0] : header;
  if (!userAgent) return null;
  const cleaned = userAgent.replace(/[\r\n]/g, '').slice(0, 400);
  return cleaned || null;
}
