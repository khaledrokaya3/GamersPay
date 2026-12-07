import { z } from 'zod';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: z.string().min(1),
    BOT_DATABASE_URL: z.string().min(1).optional(),
    BOT_SYNC_TOKEN: z.string().min(32).optional(),
    INVESTMENT_SYNC_TOKEN: z.string().min(32).optional(),
    BOT_GEARUP_PIN_ENCRYPTION_KEY: z.string().min(16).optional(),
    JWT_SECRET: z.string().min(32),
    AUTH_PEPPER: z.string().min(32),
    FRONTEND_ORIGIN: z.string().url(),
    COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
    TRUST_PROXY: z.enum(['true', 'false']).default('false'),
    ARGON2_MEMORY_COST: z.coerce.number().int().min(8192).default(19456),
    ARGON2_TIME_COST: z.coerce.number().int().min(1).default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1).default(1),
    PIN_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/),
    PIN_HMAC_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV !== 'production') return;
    if (value.COOKIE_SECURE !== 'true') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['COOKIE_SECURE'], message: 'required' });
    }
    if (!value.FRONTEND_ORIGIN.startsWith('https://')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['FRONTEND_ORIGIN'], message: 'https' });
    }
  });

export interface EnvConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  botDatabaseUrl?: string;
  botSyncToken?: string;
  investmentSyncToken?: string;
  botGearupPinEncryptionKey?: string;
  jwtSecret: string;
  authPepper: string;
  frontendOrigin: string;
  cookieSecure: boolean;
  trustProxy: boolean;
  isProduction: boolean;
  argon2MemoryCost: number;
  argon2TimeCost: number;
  argon2Parallelism: number;
  pinEncryptionKey: string;
  pinHmacKey: string;
}

export function parseEnv(source: Record<string, string | undefined>): EnvConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? 'env')))];
    throw new Error(`Invalid environment configuration: ${fields.join(', ')}`);
  }
  return {
    nodeEnv: parsed.data.NODE_ENV,
    port: parsed.data.PORT,
    databaseUrl: parsed.data.DATABASE_URL,
    botDatabaseUrl: parsed.data.BOT_DATABASE_URL,
    botSyncToken: parsed.data.BOT_SYNC_TOKEN,
    investmentSyncToken: parsed.data.INVESTMENT_SYNC_TOKEN,
    botGearupPinEncryptionKey: parsed.data.BOT_GEARUP_PIN_ENCRYPTION_KEY,
    jwtSecret: parsed.data.JWT_SECRET,
    authPepper: parsed.data.AUTH_PEPPER,
    frontendOrigin: parsed.data.FRONTEND_ORIGIN,
    cookieSecure: parsed.data.COOKIE_SECURE === 'true' || process.env.VERCEL === '1',
    trustProxy: parsed.data.TRUST_PROXY === 'true' || process.env.VERCEL === '1',
    isProduction: parsed.data.NODE_ENV === 'production',
    argon2MemoryCost: parsed.data.ARGON2_MEMORY_COST,
    argon2TimeCost: parsed.data.ARGON2_TIME_COST,
    argon2Parallelism: parsed.data.ARGON2_PARALLELISM,
    pinEncryptionKey: parsed.data.PIN_ENCRYPTION_KEY,
    pinHmacKey: parsed.data.PIN_HMAC_KEY,
  };
}
