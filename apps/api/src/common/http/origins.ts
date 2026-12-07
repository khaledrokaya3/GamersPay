import { ErrorCode } from '../../shared';
import { DomainError } from '../../shared-kernel/domain-error';

export function isAllowedFrontendOrigin(origin: string | undefined, configured: string): boolean {
  if (!origin) return true;
  const allowed = configured
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (allowed.includes(origin)) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return true;
  return (
    url.protocol === 'https:' &&
    (url.hostname === 'money-tracker-mo.vercel.app' ||
      /^money-tracker-[a-z0-9-]+\.vercel\.app$/i.test(url.hostname))
  );
}

export function webauthnParty(
  originHeader: string | undefined,
  configured: string,
): { origin: string; rpId: string } {
  if (!originHeader || !isAllowedFrontendOrigin(originHeader, configured)) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
      { path: 'origin', code: 'invalid' },
    ]);
  }
  const url = new URL(originHeader);
  return { origin: url.origin, rpId: url.hostname };
}
