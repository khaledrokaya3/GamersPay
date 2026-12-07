import {
  ErrorCode,
  isValidTimeZone,
  type SettingsDto,
  type UpdateSettingsInput,
} from '../../../shared';
import { DomainError } from '../../../shared-kernel/domain-error';
import { SettingsRepository } from '../domain/settings.repository';

export class UpdateSettingsUseCase {
  constructor(private readonly settings: SettingsRepository) {}

  execute(patch: UpdateSettingsInput): Promise<SettingsDto> {
    if (patch.timeZone !== undefined && !isValidTimeZone(patch.timeZone)) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
        { path: 'timeZone', code: 'invalid' },
      ]);
    }
    return this.settings.update(patch);
  }
}
