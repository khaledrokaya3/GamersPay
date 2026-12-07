import type { SettingsDto, UpdateSettingsInput } from '../../../shared';

export abstract class SettingsRepository {
  abstract get(): Promise<SettingsDto>;
  abstract update(patch: UpdateSettingsInput): Promise<SettingsDto>;
}
