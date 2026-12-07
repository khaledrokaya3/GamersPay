import { z } from 'zod';
import {
  DEFAULT_EXPIRY_WARNING_DAYS,
  DEFAULT_LANGUAGE,
  DEFAULT_TIME_ZONE,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from './constants';

export const passwordSchema = z
  .string()
  .regex(new RegExp(`^\\d{${PASSWORD_MIN_LENGTH},${PASSWORD_MAX_LENGTH}}$`));

export const setupSchema = z
  .object({
    password: passwordSchema,
  })
  .strict();

export const loginSchema = z
  .object({
    password: passwordSchema,
  })
  .strict();

export const changePasswordSchema = z
  .object({
    currentPassword: passwordSchema,
    newPassword: passwordSchema,
  })
  .strict()
  .refine((value) => value.currentPassword !== value.newPassword, {
    message: 'AUTH_PASSWORD_UNCHANGED',
    path: ['newPassword'],
  });

export const resetDatabaseSchema = z
  .object({
    password: passwordSchema,
  })
  .strict();

export const languageSchema = z.enum(['ar', 'en']);
export const themeSchema = z.enum(['light', 'dark', 'system']);
export const selectionStrategySchema = z.enum([
  'fifo',
  'lifo',
  'lowestCost',
  'highestCost',
  'manual',
]);

export const settingsSchema = z
  .object({
    language: languageSchema,
    theme: themeSchema,
    timeZone: z.string().min(1).max(64),
    stockSelectionStrategy: selectionStrategySchema,
    expiryWarningDays: z.number().int().min(1).max(365),
    scrambleKeypad: z.boolean(),
    webPushEnabled: z.boolean(),
  })
  .strict();

export const updateSettingsSchema = z
  .object({
    language: languageSchema.optional(),
    theme: themeSchema.optional(),
    timeZone: z.string().min(1).max(64).optional(),
    stockSelectionStrategy: selectionStrategySchema.optional(),
    expiryWarningDays: z.number().int().min(1).max(365).optional(),
    scrambleKeypad: z.boolean().optional(),
    webPushEnabled: z.boolean().optional(),
  })
  .strict();

export const sessionSchema = z
  .object({
    expiresAt: z.string(),
    remainingMs: z.number().int().nonnegative(),
  })
  .strict();

export const authStatusSchema = z
  .object({
    needsSetup: z.boolean(),
    biometric: z.boolean(),
  })
  .strict();

export const auditQuerySchema = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    action: z.string().trim().max(80).optional(),
  })
  .strict();

export const defaultSettings = {
  language: DEFAULT_LANGUAGE,
  theme: 'system' as const,
  timeZone: DEFAULT_TIME_ZONE,
  stockSelectionStrategy: 'fifo' as const,
  expiryWarningDays: DEFAULT_EXPIRY_WARNING_DAYS,
  scrambleKeypad: false,
  webPushEnabled: false,
};

export type SetupInput = z.infer<typeof setupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type ResetDatabaseInput = z.infer<typeof resetDatabaseSchema>;
export type SettingsDto = z.infer<typeof settingsSchema>;
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
export type SessionDto = z.infer<typeof sessionSchema>;
export type AuthStatusDto = z.infer<typeof authStatusSchema>;
export type Language = z.infer<typeof languageSchema>;
export type ThemeMode = z.infer<typeof themeSchema>;
export type StockSelectionStrategy = z.infer<typeof selectionStrategySchema>;

export function isValidPassword(password: string): boolean {
  return passwordSchema.safeParse(password).success;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}
