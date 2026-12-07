export const AuditAction = {
  LoginSuccess: 'auth.login.success',
  LoginFailure: 'auth.login.failure',
  Lock: 'auth.lock',
  Logout: 'auth.logout',
  PasswordChange: 'auth.password.change',
  SetupComplete: 'auth.setup.complete',
  WebauthnRegister: 'auth.webauthn.register',
  WebauthnRemove: 'auth.webauthn.remove',
  PinReveal: 'pin.reveal',
  PinExport: 'pin.export',
  PinImport: 'pin.import',
  PinRemove: 'pin.remove',
  OrderCreate: 'order.create',
  OrderCancel: 'order.cancel',
  OrderCodesExportStock: 'order.codes.export.stock',
  OrderCodesExportOrder: 'order.codes.export.order',
  OrderReturn: 'order.return',
  OrderPayment: 'order.payment',
  WalletOpening: 'wallet.opening',
  WalletPurchase: 'wallet.purchase',
  WalletConsume: 'wallet.consume',
  ExchangeRateChange: 'exchange.rate.change',
  ExchangeConvert: 'exchange.convert',
  BackupDownload: 'backup.download',
  EntryModeDraftUpdate: 'entry_mode.draft.update',
  EntryModeGoLive: 'entry_mode.go_live',
  WalletEquityCorrection: 'wallet.equity_correction',
  DatabaseReset: 'database.reset',
} as const;

export type AuditAction = (typeof AuditAction)[keyof typeof AuditAction];

const SENSITIVE_KEY = /password|pin|code|token|secret|cipher|hash/i;

export type AuditMetadata = Record<string, string | number | boolean | null>;

export function sanitizeAuditMetadata(
  metadata: AuditMetadata | undefined,
): AuditMetadata | undefined {
  if (!metadata) return undefined;
  const clean: AuditMetadata = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (SENSITIVE_KEY.test(key)) continue;
    clean[key] = value;
  }
  return clean;
}

export function parseAuditMetadata(raw: string | null): AuditMetadata | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const clean: AuditMetadata = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (SENSITIVE_KEY.test(key)) continue;
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean' ||
        value === null
      ) {
        clean[key] = value;
      }
    }
    return clean;
  } catch {
    return null;
  }
}
