import { AuthRepository } from '../domain/auth.repository';

export class GetAuthStatusUseCase {
  constructor(private readonly auth: AuthRepository) {}

  async execute(): Promise<{ needsSetup: boolean }> {
    const owner = await this.auth.findOwner();
    return { needsSetup: owner === null };
  }
}
