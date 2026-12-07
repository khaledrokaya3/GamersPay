export const SESSION_TTL_MS = 60 * 60 * 1000;
export const SESSION_WARNING_MS = 2 * 60 * 1000;

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 8;
export const PASSWORD_RECOMMENDED_LENGTH = 10;

export const LOCKOUT_TIERS = [
  { failures: 15, durationMs: 60 * 60 * 1000 },
  { failures: 10, durationMs: 15 * 60 * 1000 },
  { failures: 5, durationMs: 60 * 1000 },
] as const;

export const DEFAULT_TIME_ZONE = 'Africa/Cairo';
export const DEFAULT_LANGUAGE = 'ar' as const;
export const DEFAULT_EXPIRY_WARNING_DAYS = 3;

export const MONEY_STORAGE_SCALE = 4;
export const MONEY_DISPLAY_SCALE = 2;
