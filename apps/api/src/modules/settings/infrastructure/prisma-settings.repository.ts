import { settingsSchema, type SettingsDto, type UpdateSettingsInput } from '../../../shared';
import { Database, isUniqueViolation } from '../../../db/database';
import { SettingsRepository } from '../domain/settings.repository';

type SettingsRow = {
  language: string;
  theme: string;
  timeZone: string;
  stockSelectionStrategy: string;
  expiryWarningDays: number;
  scrambleKeypad: boolean;
  webPushEnabled: boolean;
};

const SELECT = `SELECT language, theme, time_zone AS timeZone, stock_selection_strategy AS stockSelectionStrategy,
  expiry_warning_days AS expiryWarningDays, scramble_keypad AS scrambleKeypad, web_push_enabled AS webPushEnabled
  FROM app_settings WHERE id = N'singleton'`;

export class PrismaSettingsRepository extends SettingsRepository {
  constructor(private readonly db: Database) {
    super();
  }

  override async get(): Promise<SettingsDto> {
    const existing = await this.db.one<SettingsRow>(SELECT);
    if (existing) return this.toDto(existing);
    try {
      await this.db.exec(
        `INSERT INTO app_settings (id, updated_at) VALUES (N'singleton', SYSUTCDATETIME())`,
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    const again = await this.db.one<SettingsRow>(SELECT);
    if (!again) throw new Error('Settings row is missing');
    return this.toDto(again);
  }

  override async update(patch: UpdateSettingsInput): Promise<SettingsDto> {
    const current = await this.get();
    const next = settingsSchema.parse({ ...current, ...patch });
    await this.db.exec(
      `UPDATE app_settings
       SET language = @language, theme = @theme, time_zone = @timeZone,
           stock_selection_strategy = @stockSelectionStrategy, expiry_warning_days = @expiryWarningDays,
           scramble_keypad = @scrambleKeypad, web_push_enabled = @webPushEnabled, updated_at = SYSUTCDATETIME()
       WHERE id = N'singleton'`,
      next,
    );
    return next;
  }

  private toDto(row: SettingsRow): SettingsDto {
    return settingsSchema.parse({
      ...row,
      // 'nearestExpiry' was removed from the strategy enum. A settings row
      // still holding it reads as 'fifo': pins carry no expiry dates, so the
      // two always behaved identically (oldest first). Without this mapping
      // the parse above would reject the stored row and break settings.
      stockSelectionStrategy:
        row.stockSelectionStrategy === 'nearestExpiry' ? 'fifo' : row.stockSelectionStrategy,
      timeZone: 'Africa/Cairo',
      expiryWarningDays: 3,
      scrambleKeypad: false,
    });
  }
}
