import type { SettingsDto } from '../../../shared';
import { SettingsRepository } from '../domain/settings.repository';

export class GetSettingsUseCase {
  constructor(private readonly settings: SettingsRepository) {}

  execute(): Promise<SettingsDto> {
    return this.settings.get();
  }
}
